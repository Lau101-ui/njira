import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { creatorMediaStorageEnabled } from "@/server/creator-media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return fail("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return fail("Sign in to abort this upload.", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return fail("An active creator account is required.", 403);
  if (!creatorMediaStorageEnabled()) return fail("Creator media uploads are not configured yet.", 503);

  const { id } = await params;
  const token = request.headers.get("x-upload-intent-token") ?? "";
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return fail("A valid upload intent token is required.", 401);
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: { id, creatorId: user.creatorProfile.id },
    select: { id: true, status: true, originalObjectKey: true, uploadIntentTokenHash: true, storageUploadId: true }
  });
  if (!asset) return fail("Upload intent not found.", 404);
  const suppliedHash = createHash("sha256").update(token).digest();
  const storedHash = Buffer.from(asset.uploadIntentTokenHash, "hex");
  if (storedHash.length !== suppliedHash.length || !timingSafeEqual(storedHash, suppliedHash)) return fail("Invalid upload intent token.", 401);
  if (asset.status !== "INITIATED") return fail("Only an active upload can be aborted.", 409);

  const invalidated = await prisma.creatorMediaAsset.updateMany({
    where: {
      id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED",
      uploadIntentTokenHash: asset.uploadIntentTokenHash
    },
    data: {
      status: "DELETED",
      processingErrorCode: "ABORT_CLEANUP_PENDING",
      // Keep the cleanup marker until the worker's 11-minute grace period has
      // elapsed. Part URLs can remain usable for 10 minutes after this request;
      // aborting/deleting immediately can race an in-flight signed UploadPart.
      uploadExpiresAt: new Date(),
      uploadIntentTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex")
    }
  });
  if (invalidated.count !== 1) return fail("The upload changed while it was being aborted.", 409);

  return NextResponse.json({
    data: { assetId: asset.id, status: "DELETED", cleanupPending: true },
    message: "The upload was cancelled. Storage cleanup will run after outstanding upload URLs expire."
  }, { status: 202 });
}

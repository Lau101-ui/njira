import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { createCreatorMediaPartUploadUrl, CREATOR_MEDIA_MULTIPART_PART_SIZE, creatorMediaStorageEnabled } from "@/server/creator-media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; partNumber: string }> }
) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return fail("Request origin is not allowed.", 403);

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return fail("Sign in to upload this video part.", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return fail("An active creator account is required.", 403);
  if (!creatorMediaStorageEnabled()) return fail("Creator media uploads are not configured yet.", 503);

  const { id, partNumber: rawPartNumber } = await params;
  const partNumber = Number(rawPartNumber);
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 100) return fail("Invalid video part number.", 400);

  const token = request.headers.get("x-upload-intent-token") ?? "";
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return fail("A valid upload intent token is required.", 401);
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: { id, creatorId: user.creatorProfile.id },
    select: { id: true, type: true, status: true, originalObjectKey: true, uploadIntentTokenHash: true, expectedSizeBytes: true, uploadExpiresAt: true, storageUploadId: true }
  });
  if (!asset) return fail("Upload intent not found.", 404);
  const suppliedHash = createHash("sha256").update(token).digest();
  const storedHash = Buffer.from(asset.uploadIntentTokenHash, "hex");
  if (storedHash.length !== suppliedHash.length || !timingSafeEqual(storedHash, suppliedHash)) return fail("Invalid upload intent token.", 401);
  if (asset.type !== "VIDEO" || !asset.storageUploadId) return fail("This asset is not a multipart video upload.", 400);
  if (asset.status !== "INITIATED") return fail("This upload is no longer active.", 409);
  if (asset.uploadExpiresAt.getTime() <= Date.now()) return fail("This upload intent has expired.", 410);

  const expectedSize = Number(asset.expectedSizeBytes);
  const partCount = Math.ceil(expectedSize / CREATOR_MEDIA_MULTIPART_PART_SIZE);
  if (partNumber > partCount) return fail("Part number exceeds the expected video size.", 400);
  const contentLength = partNumber === partCount
    ? expectedSize - CREATOR_MEDIA_MULTIPART_PART_SIZE * (partNumber - 1)
    : CREATOR_MEDIA_MULTIPART_PART_SIZE;

  try {
    const signed = await createCreatorMediaPartUploadUrl({
      objectKey: asset.originalObjectKey, uploadId: asset.storageUploadId,
      partNumber, contentLength
    });
    return NextResponse.json({
      data: { partNumber, uploadUrl: signed.url, method: "PUT", headers: {}, contentLength, expiresInSeconds: signed.expiresIn }
    });
  } catch {
    return fail("A secure URL for this video part could not be created.", 503);
  }
}

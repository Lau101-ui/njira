import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return error("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return error("Sign in to delete creator media.", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return error("An active creator account is required.", 403);

  const { id } = await params;
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: { id, creatorId: user.creatorProfile.id },
    select: { id: true, status: true, processingErrorCode: true }
  });
  if (!asset) return error("Media asset not found.", 404);
  if (asset.status === "DELETED") {
    return NextResponse.json({ data: { assetId: id, deleted: true, cleanupPending: asset.processingErrorCode === "MEDIA_DELETE_PENDING" || asset.processingErrorCode === "ABORT_CLEANUP_PENDING" } });
  }

  const invalidated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${user.creatorProfile!.id})::bigint)`;
    return tx.creatorMediaAsset.updateMany({
      where: { id, creatorId: user.creatorProfile!.id, status: asset.status },
      data: {
        status: "DELETED",
        visibility: "PRIVATE",
        projectId: null,
        sortOrder: 0,
        processingErrorCode: "MEDIA_DELETE_PENDING",
        uploadExpiresAt: new Date(Date.now() - 11 * 60 * 1000),
        uploadIntentTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex")
      }
    });
  });
  if (invalidated.count !== 1) return error("The media asset changed. Refresh and try again.", 409);
  return NextResponse.json({
    data: { assetId: id, deleted: true, cleanupPending: true },
    message: "Media is now private and queued for permanent storage cleanup."
  }, { status: 202 });
}

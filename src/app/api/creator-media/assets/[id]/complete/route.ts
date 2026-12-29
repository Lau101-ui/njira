import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { completeCreatorMediaMultipartUpload, creatorMediaStorageEnabled, inspectCreatorMediaObject } from "@/server/creator-media-storage";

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
  if (!session?.user?.id) return fail("Sign in to complete this upload.", 401);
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
    select: {
      id: true, status: true, originalObjectKey: true, uploadIntentTokenHash: true,
      expectedSizeBytes: true, declaredContentType: true, uploadExpiresAt: true, storageUploadId: true
    }
  });
  if (!asset) return fail("Upload intent not found.", 404);
  const suppliedHash = createHash("sha256").update(token).digest();
  const storedHash = Buffer.from(asset.uploadIntentTokenHash, "hex");
  if (storedHash.length !== suppliedHash.length || !timingSafeEqual(storedHash, suppliedHash)) return fail("Invalid upload intent token.", 401);
  if (asset.status !== "INITIATED") return fail("This upload intent is no longer awaiting completion.", 409);
  if (asset.uploadExpiresAt.getTime() <= Date.now()) return fail("This upload intent has expired.", 410);

  try {
    const expectedSizeBytes = Number(asset.expectedSizeBytes);
    if (asset.storageUploadId) {
      await completeCreatorMediaMultipartUpload({
        objectKey: asset.originalObjectKey,
        uploadId: asset.storageUploadId,
        expectedSizeBytes,
        assetId: asset.id
      });
    }
    const inspected = await inspectCreatorMediaObject({
      objectKey: asset.originalObjectKey,
      assetId: asset.id,
      expectedSizeBytes,
      declaredContentType: asset.declaredContentType
    });
    const updated = await prisma.creatorMediaAsset.updateMany({
      where: { id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED", uploadExpiresAt: { gt: new Date() }, uploadIntentTokenHash: asset.uploadIntentTokenHash },
      data: {
        status: "UPLOADED",
        actualSizeBytes: BigInt(inspected.actualSizeBytes),
        detectedContentType: inspected.detectedContentType,
        uploadedAt: new Date(),
        uploadIntentTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
        storageUploadId: null
      }
    });
    if (updated.count !== 1) return fail("This upload intent changed or expired. Refresh and try again.", 409);
    return NextResponse.json({ data: { assetId: asset.id, status: "UPLOADED" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "CREATOR_MEDIA_MULTIPART_PARTS_INCOMPLETE" || code === "CREATOR_MEDIA_MULTIPART_PARTS_INVALID") {
      return fail("The video is missing valid upload parts. Retry missing parts and complete again.", 409);
    }
    if (error instanceof Error && error.name === "PreconditionFailed") {
      await prisma.creatorMediaAsset.updateMany({
        where: { id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED", uploadIntentTokenHash: asset.uploadIntentTokenHash },
        data: { status: "REJECTED", rejectionCode: "CREATOR_MEDIA_OBJECT_ALREADY_EXISTS", processingErrorCode: "REJECTED_CLEANUP_PENDING" }
      });
      return fail("A quarantine object already exists for this upload. The intent has been rejected.", 422);
    }
    if (code === "CREATOR_MEDIA_SIZE_MISMATCH" || code === "CREATOR_MEDIA_OBJECT_MISMATCH"
      || code === "CREATOR_MEDIA_CONTENT_TYPE_MISMATCH" || code === "CREATOR_MEDIA_SIGNATURE_MISMATCH"
      || code === "CREATOR_MEDIA_EMPTY_OBJECT") {
      await prisma.creatorMediaAsset.updateMany({
        where: { id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED", uploadIntentTokenHash: asset.uploadIntentTokenHash },
        data: { status: "REJECTED", rejectionCode: code, processingErrorCode: "REJECTED_CLEANUP_PENDING" }
      });
      return fail("The uploaded object failed integrity or file-signature checks.", 422);
    }
    console.error("NJIRA creator media upload completion verification failed.");
    return fail("The uploaded object could not be verified. Retry or contact support.", 503);
  }
}

import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { CREATOR_MEDIA_UPLOAD_TTL_MS } from "@/server/creator-media-policy.mjs";
import {
  creatorMediaStorageEnabled,
  CREATOR_MEDIA_MULTIPART_PART_SIZE,
  listCreatorMediaMultipartParts,
  createCreatorMediaUploadUrl
} from "@/server/creator-media-storage";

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
  if (!session?.user?.id) return fail("Sign in to resume this upload.", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return fail("An active creator account is required.", 403);
  if (!creatorMediaStorageEnabled()) return fail("Creator media uploads are not configured yet.", 503);

  const { id } = await params;
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: { id, creatorId: user.creatorProfile.id },
    select: {
      id: true, type: true, status: true, originalObjectKey: true, displayName: true,
      declaredContentType: true, expectedSizeBytes: true, uploadExpiresAt: true, storageUploadId: true, uploadIntentTokenHash: true
    }
  });
  if (!asset) return fail("Upload intent not found.", 404);
  if (asset.type === "VIDEO" && !asset.storageUploadId) return fail("This video upload has no active multipart session.", 409);
  if (asset.type !== "VIDEO" && asset.storageUploadId) return fail("This upload has an unexpected multipart session.", 409);
  if (asset.status !== "INITIATED") return fail("This upload is no longer active.", 409);
  if (asset.uploadExpiresAt.getTime() <= Date.now()) return fail("This upload intent has expired.", 410);

  try {
    const expectedSizeBytes = Number(asset.expectedSizeBytes);
    if (asset.type !== "VIDEO") {
      const signed = await createCreatorMediaUploadUrl({
        objectKey: asset.originalObjectKey,
        contentType: asset.declaredContentType,
        contentLength: expectedSizeBytes,
        assetId: asset.id
      });
      const uploadToken = randomBytes(32).toString("base64url");
      const uploadExpiresAt = new Date(Date.now() + CREATOR_MEDIA_UPLOAD_TTL_MS);
      const updated = await prisma.creatorMediaAsset.updateMany({
        where: {
          id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED",
          storageUploadId: null, uploadExpiresAt: { gt: new Date() },
          uploadIntentTokenHash: asset.uploadIntentTokenHash
        },
        data: {
          uploadIntentTokenHash: createHash("sha256").update(uploadToken).digest("hex"),
          uploadExpiresAt
        }
      });
      if (updated.count !== 1) return fail("This upload changed or expired. Refresh and try again.", 409);
      return NextResponse.json({
        data: {
          assetId: asset.id, expectedSizeBytes, expectedDisplayName: asset.displayName,
          uploadToken, uploadMode: "SINGLE_PUT", uploadUrl: signed.url, method: "PUT",
          headers: { "Content-Type": asset.declaredContentType, "If-None-Match": "*" },
          completeEndpoint: `/api/creator-media/assets/${asset.id}/complete`,
          expiresAt: uploadExpiresAt.toISOString(), urlExpiresInSeconds: signed.expiresIn
        }
      });
    }
    const uploadedPartNumbers = await listCreatorMediaMultipartParts({
      objectKey: asset.originalObjectKey,
      uploadId: asset.storageUploadId!,
      expectedSizeBytes,
      assetId: asset.id
    });
    const uploadToken = randomBytes(32).toString("base64url");
    const updated = await prisma.creatorMediaAsset.updateMany({
      where: {
        id: asset.id, creatorId: user.creatorProfile.id, status: "INITIATED",
        storageUploadId: asset.storageUploadId, uploadExpiresAt: { gt: new Date() },
        uploadIntentTokenHash: asset.uploadIntentTokenHash
      },
      data: { uploadIntentTokenHash: createHash("sha256").update(uploadToken).digest("hex") }
    });
    if (updated.count !== 1) return fail("This upload changed or expired. Refresh and try again.", 409);

    const partCount = Math.ceil(expectedSizeBytes / CREATOR_MEDIA_MULTIPART_PART_SIZE);
    return NextResponse.json({
      data: {
        assetId: asset.id,
        expectedSizeBytes,
        expectedDisplayName: asset.displayName,
        uploadToken,
        uploadMode: "MULTIPART",
        partSizeBytes: CREATOR_MEDIA_MULTIPART_PART_SIZE,
        partCount,
        uploadedPartNumbers,
        partUrlEndpoint: `/api/creator-media/assets/${asset.id}/parts/{partNumber}/url`,
        completeEndpoint: `/api/creator-media/assets/${asset.id}/complete`,
        abortEndpoint: `/api/creator-media/assets/${asset.id}/abort`,
        expiresAt: asset.uploadExpiresAt.toISOString()
      }
    });
  } catch {
    return fail("The existing upload parts could not be recovered. Try again shortly.", 503);
  }
}

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { abortCreatorMediaMultipartUpload, createCreatorMediaUploadUrl, createCreatorMediaMultipartUpload, CREATOR_MEDIA_MULTIPART_PART_SIZE, creatorMediaStorageEnabled } from "@/server/creator-media-storage";
import { validateCreatorMediaUpload, validateCreatorMediaAccountStorage, validateCreatorProjectMediaCounts, CREATOR_MEDIA_UPLOAD_TTL_MS, CREATOR_MEDIA_MULTIPART_UPLOAD_TTL_MS } from "@/server/creator-media-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DISPLAY_NAME = 160;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function jsonError(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return jsonError("Request origin is not allowed.", 403);

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return jsonError("Sign in to upload creator media.", 401);

  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, creatorProfile: { select: { id: true } } } });
  if (!user || user.status !== "ACTIVE") return jsonError("An active account is required.", 403);
  if (!user.creatorProfile) return jsonError("An active creator profile is required.", 403);

  if (!creatorMediaStorageEnabled()) return jsonError("Creator media uploads are not configured yet.", 503);

  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("A valid JSON request body is required.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonError("Invalid upload request.", 400);
  const input = body as Record<string, unknown>;

  const type = input.type;
  const contentType = typeof input.contentType === "string" ? input.contentType.trim().toLowerCase() : "";
  const expectedSizeBytes = input.sizeBytes;
  const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
  const projectId = input.projectId === null || input.projectId === undefined || input.projectId === "" ? null : input.projectId;
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";

  if (typeof type !== "string" || typeof expectedSizeBytes !== "number") return jsonError("Media type and numeric sizeBytes are required.", 400);
  if (!displayName || displayName.length > MAX_DISPLAY_NAME || /[\u0000-\u001f\u007f]/.test(displayName)) return jsonError("displayName must contain 1 to 160 printable characters.", 400);
  if (projectId !== null && (typeof projectId !== "string" || projectId.length > 128)) return jsonError("Invalid portfolio project.", 400);
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) return jsonError("Provide an Idempotency-Key header between 8 and 128 safe characters.", 400);

  const validation = validateCreatorMediaUpload({ type, declaredContentType: contentType, expectedSizeBytes });
  if (!validation.ok) {
    const status = validation.code === "FILE_TOO_LARGE" ? 413 : 400;
    return jsonError(validation.code, status);
  }
  if (projectId && type === "PDF") return jsonError("PDFs cannot be attached to visual portfolio projects.", 400);

  if (projectId) {
    const project = await prisma.creatorPortfolioProject.findFirst({
      where: { id: projectId, creatorId: user.creatorProfile.id },
      select: { id: true }
    });
    if (!project) return jsonError("Portfolio project not found.", 404);
  }

  let created: { asset: { id: string; uploadExpiresAt: Date }; objectKey: string; uploadToken: string } | undefined;
  let multipartUploadId: string | undefined;
  try {
    created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${user.creatorProfile!.id})::bigint)`;

      const existing = await tx.creatorMediaAsset.findUnique({
        where: { creatorId_idempotencyKey: { creatorId: user.creatorProfile!.id, idempotencyKey } },
        select: { id: true, type: true, declaredContentType: true, expectedSizeBytes: true, displayName: true, projectId: true, status: true }
      });
      const recentIntents = await tx.creatorMediaAsset.count({
        where: { creatorId: user.creatorProfile!.id, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } }
      });
      if (recentIntents >= 20) throw new Error("CREATOR_MEDIA_RATE_LIMITED");

      if (existing) {
        const samePayload = existing.type === type
          && existing.declaredContentType === contentType
          && existing.expectedSizeBytes === BigInt(expectedSizeBytes)
          && existing.displayName === displayName
          && existing.projectId === projectId;
        if (!samePayload) throw new Error("IDEMPOTENCY_CONFLICT");
        throw new Error("IDEMPOTENCY_REPLAY");
      }

      const quotaAssets = await tx.creatorMediaAsset.aggregate({
        where: {
          creatorId: user.creatorProfile!.id,
          OR: [
            { status: { not: "DELETED" } },
            { processingErrorCode: "ABORT_CLEANUP_PENDING" }
          ],
          AND: [{ OR: [{ status: { not: "INITIATED" } }, { uploadExpiresAt: { gt: new Date() } }] }]
        },
        _sum: { expectedSizeBytes: true }
      });
      const reservedBytes = quotaAssets._sum.expectedSizeBytes ?? 0n;
      const storageQuota = validateCreatorMediaAccountStorage({ reservedBytes, requestedBytes: BigInt(expectedSizeBytes) });
      if (!storageQuota.ok) throw new Error("ACCOUNT_STORAGE_LIMIT_REACHED");

      const storageUsage = await getCreatorMediaStorageUsage(tx, user.creatorProfile!.id);
      const quota = validateCreatorMediaAccountStorage({
        reservedBytes: storageUsage.usedBytes,
        requestedBytes: BigInt(expectedSizeBytes)
      });
      if (!quota.ok) throw new Error("ACCOUNT_STORAGE_LIMIT_REACHED");

      if (projectId) {
        const counts = await tx.creatorMediaAsset.groupBy({
          by: ["type"],
          where: {
            projectId,
            status: { in: ["INITIATED", "UPLOADED", "QUARANTINED", "SCANNING", "PROCESSING", "READY"] },
            OR: [{ status: { not: "INITIATED" } }, { uploadExpiresAt: { gt: new Date() } }]
          },
          _count: { _all: true }
        });
        const imageCount = counts.find((row) => row.type === "IMAGE")?._count._all ?? 0;
        const videoCount = counts.find((row) => row.type === "VIDEO")?._count._all ?? 0;
        const totalCount = counts.reduce((sum, row) => sum + row._count._all, 0);
        const quota = validateCreatorProjectMediaCounts({ imageCount, videoCount, totalCount });
        if (!quota.ok) throw new Error("PROJECT_MEDIA_LIMIT_REACHED");
      }

      const assetId = randomUUID();
      const uploadToken = randomBytes(32).toString("base64url");
      const uploadIntentTokenHash = createHash("sha256").update(uploadToken).digest("hex");
      const objectKey = `quarantine/creator-media/${user.creatorProfile!.id}/${assetId}/original`;
      const uploadTtlMs = type === "VIDEO" ? CREATOR_MEDIA_MULTIPART_UPLOAD_TTL_MS : CREATOR_MEDIA_UPLOAD_TTL_MS;
      const uploadExpiresAt = new Date(Date.now() + uploadTtlMs);

      const asset = await tx.creatorMediaAsset.create({
        data: {
          id: assetId,
          creatorId: user.creatorProfile!.id,
          projectId,
          type: type as "IMAGE" | "VIDEO" | "PDF",
          status: "INITIATED",
          visibility: "PRIVATE",
          originalObjectKey: objectKey,
          uploadIntentTokenHash,
          idempotencyKey,
          displayName,
          declaredContentType: contentType,
          expectedSizeBytes: BigInt(expectedSizeBytes),
          uploadExpiresAt
        },
        select: { id: true, uploadExpiresAt: true }
      });
      return { asset, objectKey, uploadToken };
    });

    // Videos use multipart upload so interrupted transfers can resume by retrying
    // only failed parts. Images and PDFs keep the simpler conditional single PUT.
    if (type === "VIDEO") {
      multipartUploadId = await createCreatorMediaMultipartUpload({
        objectKey: created.objectKey, contentType, assetId: created.asset.id
      });
      const stored = await prisma.creatorMediaAsset.updateMany({
        where: { id: created.asset.id, creatorId: user.creatorProfile.id, status: "INITIATED" },
        data: { storageUploadId: multipartUploadId }
      });
      if (stored.count !== 1) {
        await prisma.creatorMediaAsset.deleteMany({ where: { id: created.asset.id, status: "INITIATED" } });
        throw new Error("MULTIPART_INTENT_PERSIST_FAILED");
      }
      const partCount = Math.ceil(expectedSizeBytes / CREATOR_MEDIA_MULTIPART_PART_SIZE);
      return NextResponse.json({
        data: {
          assetId: created.asset.id, uploadToken: created.uploadToken,
          uploadMode: "MULTIPART", partSizeBytes: CREATOR_MEDIA_MULTIPART_PART_SIZE,
          partCount, partUrlEndpoint: `/api/creator-media/assets/${created.asset.id}/parts/{partNumber}/url`,
          completeEndpoint: `/api/creator-media/assets/${created.asset.id}/complete`,
          resumeEndpoint: `/api/creator-media/assets/${created.asset.id}/resume`,
          abortEndpoint: `/api/creator-media/assets/${created.asset.id}/abort`,
          expiresAt: created.asset.uploadExpiresAt.toISOString(), status: "INITIATED"
        }
      }, { status: 201 });
    }

    const signed = await createCreatorMediaUploadUrl({
      objectKey: created.objectKey, contentType, contentLength: expectedSizeBytes, assetId: created.asset.id
    });
    return NextResponse.json({
      data: {
        assetId: created.asset.id, uploadToken: created.uploadToken,
        uploadMode: "SINGLE_PUT", uploadUrl: signed.url, method: "PUT",
        headers: { "Content-Type": contentType, "If-None-Match": "*" },
        expiresAt: created.asset.uploadExpiresAt.toISOString(),
        urlExpiresInSeconds: signed.expiresIn, status: "INITIATED"
      }
    }, { status: 201 });
  } catch (error) {
    if (multipartUploadId && created?.objectKey) {
      await abortCreatorMediaMultipartUpload({ objectKey: created.objectKey, uploadId: multipartUploadId }).catch(() => undefined);
    }
    if (created?.asset.id) {
      await prisma.creatorMediaAsset.deleteMany({ where: { id: created.asset.id, status: "INITIATED" } }).catch(() => undefined);
    }
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT") return jsonError("This idempotency key was already used with different upload details.", 409);
    if (error instanceof Error && error.message === "IDEMPOTENCY_REPLAY") return jsonError("This upload intent already exists. Use a new idempotency key to start another upload.", 409);
    if (error instanceof Error && error.message === "ACCOUNT_STORAGE_LIMIT_REACHED") return jsonError("This upload would exceed the creator storage allowance.", 409);
    if (error instanceof Error && error.message === "PROJECT_MEDIA_LIMIT_REACHED") return jsonError("This portfolio project has reached its media limit.", 409);
    if (error instanceof Error && error.message === "ACCOUNT_STORAGE_LIMIT_REACHED") return jsonError(`Your creator media storage limit of ${Math.round(CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES / (1024 * 1024 * 1024))} GiB has been reached. Remove media you no longer need or contact NJIRA support for a higher limit.`, 409);
    if (error instanceof Error && error.message === "CREATOR_MEDIA_RATE_LIMITED") return jsonError("Too many upload intents were created. Try again later.", 429);
    console.error("NJIRA creator media upload intent creation failed.");
    return jsonError("A secure upload intent could not be created.", 503);
  }
}

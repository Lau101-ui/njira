import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import {
  S3Client, CreateBucketCommand, PutObjectCommand, HeadObjectCommand,
  DeleteObjectCommand, CreateMultipartUploadCommand, UploadPartCommand,
  ListPartsCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand
} from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";
import { claimUploadedAsset } from "../services/creator-media-worker/worker-lifecycle.mjs";
import { buildLeaseFenceWhere } from "../services/creator-media-worker/worker-lease.mjs";
import { expectedDerivativeVariants, persistReadyDerivatives } from "../services/creator-media-worker/worker-finalization.mjs";
import { cleanupDeletedCreatorMediaAsset } from "../services/creator-media-worker/worker-cleanup.mjs";

const enabled = process.env.CREATOR_MEDIA_INTEGRATION === "true";
const prisma = new PrismaClient();
const endpoint = process.env.CREATOR_MEDIA_TEST_S3_ENDPOINT || "http://127.0.0.1:59000";
const bucket = process.env.CREATOR_MEDIA_TEST_BUCKET || "njira-creator-media-integration";
const s3 = new S3Client({
  region: "us-east-1",
  endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.CREATOR_MEDIA_TEST_S3_ACCESS_KEY || "njia_test",
    secretAccessKey: process.env.CREATOR_MEDIA_TEST_S3_SECRET_KEY || "njia_test_password"
  }
});
const prefix = `integration-tests/${randomUUID()}`;
const createdAssetIds = [];
let creatorId;
let userId;

before(async () => {
  if (!enabled) return;
  await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch((error) => {
    if (error.name !== "BucketAlreadyOwnedByYou" && error.name !== "BucketAlreadyExists") throw error;
  });
  const user = await prisma.user.create({
    data: { email: `creator-media-test-${randomUUID()}@example.invalid`, name: "Integration Test" }
  });
  userId = user.id;
  const creator = await prisma.creatorProfile.create({
    data: { userId, handle: `media-test-${randomUUID().slice(0, 12)}`, displayName: "Integration Test Creator" }
  });
  creatorId = creator.id;
});

after(async () => {
  if (enabled) {
    for (const id of createdAssetIds) {
      const asset = await prisma.creatorMediaAsset.findUnique({
        where: { id }, include: { derivatives: true }
      }).catch(() => null);
      if (asset) {
        for (const derivative of asset.derivatives) {
          await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: derivative.objectKey })).catch(() => {});
        }
        await prisma.creatorMediaAsset.delete({ where: { id } }).catch(() => {});
      }
    }
    await prisma.creatorProfile.deleteMany({ where: { id: creatorId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  }
  await prisma.$disconnect();
  s3.destroy();
});

async function makeAsset(status = "UPLOADED") {
  const key = `${prefix}/original-${randomUUID()}.png`;
  const asset = await prisma.creatorMediaAsset.create({
    data: {
      creatorId, type: "IMAGE", status, visibility: "PRIVATE",
      originalObjectKey: key,
      uploadIntentTokenHash: createHash("sha256").update(randomUUID()).digest("hex"),
      displayName: "integration-test.png",
      declaredContentType: "image/png",
      expectedSizeBytes: 4n,
      actualSizeBytes: 4n,
      uploadExpiresAt: new Date(Date.now() + 60_000)
    }
  });
  createdAssetIds.push(asset.id);
  return asset;
}

test("PostgreSQL permits exactly one competing worker claim", { skip: !enabled }, async () => {
  const asset = await makeAsset();
  const expires = new Date(Date.now() + 45 * 60_000);
  const results = await Promise.all([
    claimUploadedAsset(prisma, { assetId: asset.id, leaseToken: "worker-integration-a", leaseExpiresAt: expires }),
    claimUploadedAsset(prisma, { assetId: asset.id, leaseToken: "worker-integration-b", leaseExpiresAt: expires })
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  const stored = await prisma.creatorMediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
  assert.equal(stored.status, "QUARANTINED");
  assert.ok(["worker-integration-a", "worker-integration-b"].includes(stored.workerLeaseToken));
});

test("deletion during processing fences READY and rolls back derivative rows", { skip: !enabled }, async () => {
  const asset = await makeAsset();
  const token = "worker-delete-race";
  const expires = new Date(Date.now() + 45 * 60_000);
  assert.equal(await claimUploadedAsset(prisma, { assetId: asset.id, leaseToken: token, leaseExpiresAt: expires }), true);
  await prisma.creatorMediaAsset.update({
    where: { id: asset.id },
    data: { status: "DELETED", visibility: "PRIVATE", workerLeaseToken: null, workerLeaseExpiresAt: null }
  });
  const derivative = {
    assetId: asset.id, variant: "thumb", objectKey: `${prefix}/thumb-${asset.id}.webp`,
    contentType: "image/webp", sizeBytes: 10n
  };
  await assert.rejects(prisma.$transaction((tx) => persistReadyDerivatives(tx, {
    assetId: asset.id, expectedVariants: expectedDerivativeVariants("IMAGE"),
    records: [
      derivative,
      { ...derivative, variant: "card", objectKey: `${prefix}/card-${asset.id}.webp` },
      { ...derivative, variant: "detail", objectKey: `${prefix}/detail-${asset.id}.webp` }
    ],
    leaseWhere: buildLeaseFenceWhere({ id: asset.id, status: "PROCESSING", token, now: new Date() })
  })), /ASSET_STATE_CHANGED/);
  assert.equal(await prisma.creatorMediaDerivative.count({ where: { assetId: asset.id } }), 0);
  assert.equal((await prisma.creatorMediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).status, "DELETED");
});

test("uploaded derivative with failed DB finalisation is an orphan that cleanup can remove", { skip: !enabled }, async () => {
  const asset = await makeAsset();
  const objectKey = `${prefix}/orphan-${asset.id}.webp`;
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: Buffer.from("test-derivative") }));
  const uploaded = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
  assert.equal(uploaded.ContentLength, Buffer.byteLength("test-derivative"));
  const records = expectedDerivativeVariants("IMAGE").map((variant) => ({
    assetId: asset.id, variant,
    objectKey: variant === "thumb" ? objectKey : `${prefix}/${variant}-${asset.id}.webp`,
    contentType: "image/webp", sizeBytes: 10n
  }));
  await assert.rejects(prisma.$transaction((tx) => persistReadyDerivatives(tx, {
    assetId: asset.id, expectedVariants: expectedDerivativeVariants("IMAGE"), records,
    leaseWhere: buildLeaseFenceWhere({
      id: asset.id, status: "PROCESSING", token: "stale-worker-token", now: new Date()
    })
  })), /ASSET_STATE_CHANGED/);
  assert.equal(await prisma.creatorMediaDerivative.count({ where: { assetId: asset.id } }), 0);
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
  await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey })));
});


test("deleted asset cleanup removes original and derivative objects before clearing PostgreSQL records", { skip: !enabled }, async () => {
  const asset = await makeAsset("DELETED");
  const originalKey = asset.originalObjectKey;
  const derivativeKey = `${prefix}/cleanup-derivative-${asset.id}.webp`;
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: originalKey, Body: Buffer.from("original") }));
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: derivativeKey, Body: Buffer.from("derivative") }));
  await prisma.creatorMediaDerivative.create({
    data: {
      assetId: asset.id,
      variant: "thumb",
      objectKey: derivativeKey,
      contentType: "image/webp",
      sizeBytes: BigInt(Buffer.byteLength("derivative"))
    }
  });
  await prisma.creatorMediaAsset.update({
    where: { id: asset.id },
    data: { processingErrorCode: "MEDIA_DELETE_PENDING" }
  });
  const pending = await prisma.creatorMediaAsset.findUniqueOrThrow({
    where: { id: asset.id },
    include: { derivatives: true }
  });
  const result = await cleanupDeletedCreatorMediaAsset({
    db: prisma,
    asset: pending,
    deleteObject: async (key) => {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }
  });
  assert.equal(result.deletedObjectCount, 2);
  await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: bucket, Key: originalKey })));
  await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: bucket, Key: derivativeKey })));
  const stored = await prisma.creatorMediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
  assert.equal(stored.processingErrorCode, null);
  assert.equal(await prisma.creatorMediaDerivative.count({ where: { assetId: asset.id } }), 0);
});


test("S3-compatible storage supports multipart listing, completion, and abort", { skip: !enabled }, async () => {
  const objectKey = `${prefix}/multipart-${randomUUID()}.mp4`;
  const body = Buffer.from("multipart-integration-payload");
  const started = await s3.send(new CreateMultipartUploadCommand({
    Bucket: bucket, Key: objectKey, ContentType: "video/mp4"
  }));
  assert.ok(started.UploadId);
  const part = await s3.send(new UploadPartCommand({
    Bucket: bucket, Key: objectKey, UploadId: started.UploadId,
    PartNumber: 1, Body: body, ContentLength: body.length
  }));
  assert.ok(part.ETag);
  const listed = await s3.send(new ListPartsCommand({
    Bucket: bucket, Key: objectKey, UploadId: started.UploadId
  }));
  assert.equal(listed.Parts?.length, 1);
  assert.equal(listed.Parts?.[0]?.PartNumber, 1);
  assert.equal(listed.Parts?.[0]?.Size, body.length);
  await s3.send(new CompleteMultipartUploadCommand({
    Bucket: bucket, Key: objectKey, UploadId: started.UploadId,
    MultipartUpload: { Parts: [{ PartNumber: 1, ETag: part.ETag }] }
  }));
  const completed = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
  assert.equal(completed.ContentLength, body.length);
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));

  const abandonedKey = `${prefix}/multipart-abort-${randomUUID()}.mp4`;
  const abandoned = await s3.send(new CreateMultipartUploadCommand({
    Bucket: bucket, Key: abandonedKey, ContentType: "video/mp4"
  }));
  assert.ok(abandoned.UploadId);
  await s3.send(new AbortMultipartUploadCommand({
    Bucket: bucket, Key: abandonedKey, UploadId: abandoned.UploadId
  }));
  await assert.rejects(s3.send(new ListPartsCommand({
    Bucket: bucket, Key: abandonedKey, UploadId: abandoned.UploadId
  })));
});

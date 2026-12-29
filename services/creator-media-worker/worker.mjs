import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { PrismaClient } from "@prisma/client";
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, AbortMultipartUploadCommand, ListObjectsV2Command, HeadObjectCommand } from "@aws-sdk/client-s3";
import { fileTypeFromFile } from "file-type";
import sharp from "sharp";
import { buildLeaseFenceWhere } from "./worker-lease.mjs";
import { cleanupUploadedObjects, expectedDerivativeVariants, persistReadyDerivatives } from "./worker-finalization.mjs";
import { claimUploadedAsset } from "./worker-lifecycle.mjs";
import { writeClamAvChunk } from "./clamav-stream.mjs";

const prisma = new PrismaClient();
const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required worker configuration: ${name}`);
  return value;
};
const MAX_BYTES = 500 * 1024 * 1024;
const POLL_MS = Number(process.env.WORKER_POLL_MS || 3000);
const WORKER_ID = `creator-media-${process.pid}-${randomUUID()}`;
const accountId = required("R2_ACCOUNT_ID");
const bucket = required("R2_CREATOR_MEDIA_BUCKET");
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  forcePathStyle: true,
  credentials: {
    accessKeyId: required("R2_CREATOR_MEDIA_WORKER_ACCESS_KEY_ID"),
    secretAccessKey: required("R2_CREATOR_MEDIA_WORKER_SECRET_ACCESS_KEY")
  }
});
const CLAMAV_HOST = process.env.CREATOR_MEDIA_CLAMAV_HOST || "clamav";
const CLAMAV_PORT = Number(process.env.CREATOR_MEDIA_CLAMAV_PORT || 3310);

function run(command, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, OMP_NUM_THREADS: "1" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); if (stdout.length > 64_000) child.kill("SIGKILL"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); if (stderr.length > 64_000) child.kill("SIGKILL"); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`MEDIA_TOOL_FAILED:${command}:${code}:${stderr.slice(-2000)}`));
    });
  });
}

async function scanFile(filePath, sizeBytes) {
  if (sizeBytes > MAX_BYTES) throw new Error("FILE_TOO_LARGE");
  await new Promise((resolve, reject) => {
    const socket = connect({ host: CLAMAV_HOST, port: CLAMAV_PORT });
    let response = "";
    let settled = false;
    const finish = (error, verdict) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(verdict);
    };
    const timer = setTimeout(() => finish(new Error("CLAMAV_TIMEOUT")), 180_000);
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (response.includes("\0") || response.includes("\n")) {
        const line = response.replace(/\0.*$/s, "").trim();
        if (line.endsWith(": OK")) finish(null, "clean");
        else if (line.includes(" FOUND")) finish(new Error("MALWARE_DETECTED"));
        else finish(new Error("CLAMAV_UNEXPECTED_RESPONSE"));
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => { if (!settled) finish(new Error("CLAMAV_CONNECTION_CLOSED")); });
    socket.on("connect", async () => {
      socket.write(Buffer.from("zINSTREAM\0"));
      try {
        for await (const chunk of createReadStream(filePath, { highWaterMark: 64 * 1024 })) {
          const header = Buffer.alloc(4);
          header.writeUInt32BE(chunk.length, 0);
          // Write each frame component independently; short-circuiting here can drop payload bytes.
          await writeClamAvChunk(socket, header);
          await writeClamAvChunk(socket, chunk);
        }
        socket.end(Buffer.alloc(4));
      } catch (error) { finish(error); }
    });
  });
}

async function downloadOriginal(asset, directory) {
  const path = join(directory, "original");
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: asset.originalObjectKey }));
  if (!response.Body) throw new Error("STORAGE_OBJECT_EMPTY");
  const hash = createHash("sha256");
  let bytes = 0;
  const meter = new (await import("node:stream")).Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES || bytes > Number(asset.expectedSizeBytes)) return callback(new Error("FILE_TOO_LARGE"));
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  await pipeline(response.Body, meter, createWriteStream(path, { flags: "wx" }));
  if (bytes !== Number(asset.expectedSizeBytes)) throw new Error("CREATOR_MEDIA_SIZE_MISMATCH");
  return { path, bytes, sha256: hash.digest("hex") };
}

async function createImageDerivatives(asset, inputPath, directory) {
  const metadata = await sharp(inputPath, { limitInputPixels: 80_000_000, failOn: "error" }).metadata();
  if (!metadata.width || !metadata.height || metadata.width > 12_000 || metadata.height > 12_000) throw new Error("IMAGE_DIMENSIONS_INVALID");
  const variants = [
    { name: "thumb", width: 480, height: 360 },
    { name: "card", width: 1280, height: 960 },
    { name: "detail", width: 2400, height: 1800 }
  ];
  const output = [];
  for (const variant of variants) {
    const path = join(directory, `${variant.name}.webp`);
    await sharp(inputPath, { limitInputPixels: 80_000_000, failOn: "error" })
      .rotate()
      .resize({ width: variant.width, height: variant.height, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 84, effort: 4 })
      .toFile(path);
    const info = await sharp(path).metadata();
    output.push({ variant: variant.name, path, contentType: "image/webp", width: info.width ?? null, height: info.height ?? null });
  }
  return output;
}

async function createVideoDerivatives(inputPath, directory) {
  const probe = JSON.parse(await run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height",
    "-of", "json", inputPath
  ], 30_000));
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const duration = Number(probe.format?.duration || 0);
  if (!video || !Number.isFinite(duration) || duration <= 0 || duration > 600
    || !Number.isFinite(video.width) || !Number.isFinite(video.height)
    || video.width <= 0 || video.height <= 0 || video.width > 3840 || video.height > 2160) throw new Error("VIDEO_PROFILE_UNSUPPORTED");
  const outputPath = join(directory, "playback.mp4");
  await run("ffmpeg", [
    "-nostdin", "-v", "error", "-i", inputPath, "-map", "0:v:0", "-map", "0:a:0?",
    "-filter_threads", "1", "-threads", "2", "-vf", "scale=min(1920\\,iw):-2", "-c:v", "libx264", "-preset", "veryfast",
    "-crf", "24", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", "-fs", "120M", outputPath
  ], 20 * 60_000);
  const outputInfo = await stat(outputPath);
  if (outputInfo.size > 120 * 1024 * 1024) throw new Error("VIDEO_OUTPUT_TOO_LARGE");
  const poster = join(directory, "poster.webp");
  try {
    await run("ffmpeg", ["-nostdin", "-v", "error", "-ss", "1", "-i", inputPath, "-frames:v", "1", "-vf", "scale=min(1280\\,iw):-2", "-y", poster], 60_000);
  } catch {
    // Very short clips may not contain a frame at one second.
    await run("ffmpeg", ["-nostdin", "-v", "error", "-i", inputPath, "-frames:v", "1", "-vf", "scale=min(1280\\,iw):-2", "-y", poster], 60_000);
  }
  return [
    { variant: "playback", path: outputPath, contentType: "video/mp4", durationMs: Math.round(duration * 1000) },
    { variant: "poster", path: poster, contentType: "image/webp" }
  ];
}

async function createPdfDerivative(inputPath, directory) {
  const info = await run("pdfinfo", ["-f", "1", "-l", "1", inputPath], 20_000);
  const pageMatch = info.match(/Pages:\s+(\d+)/);
  if (!pageMatch || Number(pageMatch[1]) < 1 || Number(pageMatch[1]) > 1000) throw new Error("PDF_PARSE_FAILED");
  const prefix = join(directory, "pdf-preview");
  await run("pdftoppm", ["-f", "1", "-l", "1", "-singlefile", "-scale-to", "1600", "-png", inputPath, prefix], 60_000);
  const pngPath = `${prefix}.png`;
  const path = `${prefix}.webp`;
  await sharp(pngPath, { limitInputPixels: 30_000_000 }).webp({ quality: 82 }).toFile(path);
  return [{ variant: "preview", path, contentType: "image/webp" }];
}

async function uploadDerivative(asset, derivative) {
  const objectKey = `derivatives/creator-media/${asset.creatorId}/${asset.id}/${derivative.variant}-${randomUUID()}`;
  const details = await stat(derivative.path);
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: objectKey, Body: createReadStream(derivative.path),
    ContentLength: details.size, ContentType: derivative.contentType,
    Metadata: { assetid: asset.id, variant: derivative.variant }
  }));
  return {
    assetId: asset.id, variant: derivative.variant, objectKey,
    contentType: derivative.contentType, sizeBytes: BigInt(details.size),
    width: derivative.width ?? null, height: derivative.height ?? null,
    durationMs: derivative.durationMs ?? null
  };
}

async function processAsset(asset) {
  const uploadedDerivativeKeys = [];
  let leaseLost = false;
  let heartbeatRunning = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || leaseLost) return;
    heartbeatRunning = true;
    try {
      const renewed = await prisma.creatorMediaAsset.updateMany({
        where: buildLeaseFenceWhere({ id: asset.id, status: ["SCANNING", "PROCESSING"], token: asset.workerLeaseToken }),
        data: { workerLeaseExpiresAt: new Date(Date.now() + 45 * 60 * 1000) }
      });
      if (renewed.count !== 1) leaseLost = true;
    } catch (error) {
      console.error(JSON.stringify({
        event: "creator_media_worker_lease_renewal_failed",
        assetId: asset.id,
        message: error instanceof Error ? error.message : "unknown"
      }));
    } finally {
      heartbeatRunning = false;
    }
  }, 5 * 60 * 1000);
  heartbeat.unref?.();
  let directory;
  try {
    // Create the temp directory inside the protected block so setup failures
    // cannot leave the lease heartbeat running indefinitely.
    directory = await mkdtemp(join(tmpdir(), "njira-media-"));
    const downloaded = await downloadOriginal(asset, directory);
    const detected = await fileTypeFromFile(downloaded.path);
    if (!detected || detected.mime !== asset.declaredContentType) throw new Error("CREATOR_MEDIA_SIGNATURE_MISMATCH");
    await scanFile(downloaded.path, downloaded.bytes);

    const current = await prisma.creatorMediaAsset.updateMany({
      where: buildLeaseFenceWhere({ id: asset.id, status: "SCANNING", token: asset.workerLeaseToken }),
      data: { scannedAt: new Date(), sha256: downloaded.sha256, actualSizeBytes: BigInt(downloaded.bytes), detectedContentType: detected.mime, status: "PROCESSING" }
    });
    if (current.count !== 1) throw new Error("ASSET_STATE_CHANGED");

    let outputs;
    if (asset.type === "IMAGE") outputs = await createImageDerivatives(asset, downloaded.path, directory);
    else if (asset.type === "VIDEO") outputs = await createVideoDerivatives(downloaded.path, directory);
    else if (asset.type === "PDF") outputs = await createPdfDerivative(downloaded.path, directory);
    else throw new Error("MEDIA_TYPE_UNSUPPORTED");

    const records = [];
    for (const output of outputs) {
      const record = await uploadDerivative(asset, output);
      uploadedDerivativeKeys.push(record.objectKey);
      records.push(record);
    }
    if (leaseLost) throw new Error("WORKER_LEASE_LOST");
    await prisma.$transaction(async (tx) => {
      await persistReadyDerivatives(tx, {
        assetId: asset.id,
        leaseWhere: buildLeaseFenceWhere({
          id: asset.id, status: "PROCESSING", token: asset.workerLeaseToken
        }),
        expectedVariants: expectedDerivativeVariants(asset.type),
        records,
        processedAt: new Date()
      });
    });
    console.log(JSON.stringify({ event: "creator_media_ready", assetId: asset.id, derivativeCount: records.length }));
  } catch (error) {
    const cleanupFailures = await cleanupUploadedObjects(
      uploadedDerivativeKeys,
      (Key) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }))
    );
    if (cleanupFailures.length) {
      console.error(JSON.stringify({
        event: "creator_media_derivative_cleanup_incomplete",
        assetId: asset.id,
        failedObjectCount: cleanupFailures.length
      }));
    }
    const code = error instanceof Error ? error.message.slice(0, 100) : "PROCESSING_FAILED";
    const rejectedCodes = new Set(["MALWARE_DETECTED", "CREATOR_MEDIA_SIGNATURE_MISMATCH", "CREATOR_MEDIA_SIZE_MISMATCH", "FILE_TOO_LARGE", "IMAGE_DIMENSIONS_INVALID", "VIDEO_PROFILE_UNSUPPORTED", "VIDEO_OUTPUT_TOO_LARGE", "PDF_PARSE_FAILED"]);
    const rejected = rejectedCodes.has(code);
    // Failure finalisation must obey the same unexpired lease fence as READY.
    // A worker whose lease expired may clean up its own uploaded objects, but it
    // must not overwrite state after another process/operator has taken over.
    await prisma.creatorMediaAsset.updateMany({
      where: buildLeaseFenceWhere({
        id: asset.id,
        status: ["QUARANTINED", "SCANNING", "PROCESSING"],
        token: asset.workerLeaseToken
      }),
      data: { status: rejected ? "REJECTED" : "PROCESSING_FAILED", rejectionCode: rejected ? code : undefined, processingErrorCode: rejected ? null : code, workerLeaseToken: null, workerLeaseExpiresAt: null }
    });
    console.error(JSON.stringify({ event: "creator_media_processing_failed", assetId: asset.id, code }));
  } finally {
    clearInterval(heartbeat);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

async function cleanupAbandonedUploads() {
  // Wait beyond the maximum 10-minute presigned URL lifetime so a PUT already
  // in flight cannot recreate an object immediately after cleanup.
  const expiredBefore = new Date(Date.now() - 11 * 60 * 1000);
  const expired = await prisma.creatorMediaAsset.findMany({
    where: { status: "INITIATED", uploadExpiresAt: { lt: expiredBefore } },
    orderBy: { uploadExpiresAt: "asc" },
    take: 25,
    select: { id: true, uploadIntentTokenHash: true }
  });

  for (const asset of expired) {
    await prisma.creatorMediaAsset.updateMany({
      where: {
        id: asset.id, status: "INITIATED",
        uploadExpiresAt: { lt: expiredBefore },
        uploadIntentTokenHash: asset.uploadIntentTokenHash
      },
      data: {
        status: "DELETED",
        processingErrorCode: "ABORT_CLEANUP_PENDING",
        uploadIntentTokenHash: createHash("sha256").update(randomUUID()).digest("hex")
      }
    });
  }

  const pending = await prisma.creatorMediaAsset.findMany({
    where: {
      status: "DELETED",
      OR: [
        { processingErrorCode: "MEDIA_DELETE_PENDING" },
        { processingErrorCode: "ABORT_CLEANUP_PENDING", uploadExpiresAt: { lt: expiredBefore } }
      ]
    },
    orderBy: { updatedAt: "asc" },
    take: 50,
    select: {
      id: true, originalObjectKey: true, storageUploadId: true, processingErrorCode: true,
      derivatives: { select: { id: true, objectKey: true } }
    }
  });

  for (const asset of pending) {
    try {
      if (asset.storageUploadId) {
        try {
          await s3.send(new AbortMultipartUploadCommand({
            Bucket: bucket, Key: asset.originalObjectKey, UploadId: asset.storageUploadId
          }));
        } catch (error) {
          if (!(error instanceof Error && error.name === "NoSuchUpload")) throw error;
        }
      }
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: asset.originalObjectKey }));
      for (const derivative of asset.derivatives) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: derivative.objectKey }));
      }
      await prisma.$transaction(async (tx) => {
        await tx.creatorMediaDerivative.deleteMany({ where: { assetId: asset.id } });
        await tx.creatorMediaAsset.updateMany({
          where: { id: asset.id, status: "DELETED", processingErrorCode: asset.processingErrorCode },
          data: { storageUploadId: null, processingErrorCode: null }
        });
      });
      console.log(JSON.stringify({ event: "creator_media_storage_deleted", assetId: asset.id, derivativeCount: asset.derivatives.length }));
    } catch (error) {
      console.error(JSON.stringify({
        event: "creator_media_storage_cleanup_failed",
        assetId: asset.id,
        message: error instanceof Error ? error.message : "unknown"
      }));
    }
  }
}

const RECONCILIATION_INTERVAL_MS = Number(process.env.CREATOR_MEDIA_RECONCILIATION_INTERVAL_MS || 30 * 60 * 1000);
const ORPHAN_GRACE_MS = Number(process.env.CREATOR_MEDIA_ORPHAN_GRACE_MS || 48 * 60 * 60 * 1000);
const ORPHAN_DELETE_ENABLED = process.env.CREATOR_MEDIA_ORPHAN_DELETE_ENABLED === "true";
let lastReconciliationAt = 0;
let readyAssetOffset = 0;


async function objectExists(objectKey) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
    return true;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const status = error && typeof error === "object" && "$metadata" in error
      ? error.$metadata?.httpStatusCode
      : undefined;
    if (name === "NotFound" || name === "NoSuchKey" || status === 404) return false;
    throw error;
  }
}

async function reconcileStorage() {
  const startedAt = Date.now();
  const cutoff = new Date(Date.now() - ORPHAN_GRACE_MS);
  let scanned = 0;
  let orphanCandidates = 0;
  let deletedOrphans = 0;
  let missingOriginals = 0;
  let missingDerivatives = 0;
  let continuationToken;

  // Inventory is paginated and bounded by the two dedicated media prefixes.
  while (true) {
    const listed = await s3.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: "quarantine/creator-media/",
      ContinuationToken: continuationToken,
      MaxKeys: 500
    }));
    for (const object of listed.Contents ?? []) {
      if (!object.Key || !object.LastModified || object.LastModified >= cutoff) continue;
      scanned += 1;
      const reference = await prisma.creatorMediaAsset.findFirst({
        where: { originalObjectKey: object.Key },
        select: { id: true }
      });
      if (reference) continue;
      orphanCandidates += 1;
      console.warn(JSON.stringify({
        event: "creator_media_orphan_candidate",
        objectAgeHours: Math.floor((Date.now() - object.LastModified.getTime()) / 3_600_000),
        deletionEnabled: ORPHAN_DELETE_ENABLED
      }));
      if (ORPHAN_DELETE_ENABLED) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }));
        deletedOrphans += 1;
      }
    }
    if (!listed.IsTruncated || !listed.NextContinuationToken) break;
    continuationToken = listed.NextContinuationToken;
  }

  continuationToken = undefined;
  while (true) {
    const listed = await s3.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: "derivatives/creator-media/",
      ContinuationToken: continuationToken,
      MaxKeys: 500
    }));
    for (const object of listed.Contents ?? []) {
      if (!object.Key || !object.LastModified || object.LastModified >= cutoff) continue;
      scanned += 1;
      const reference = await prisma.creatorMediaDerivative.findUnique({
        where: { objectKey: object.Key },
        select: { id: true }
      });
      if (reference) continue;
      orphanCandidates += 1;
      console.warn(JSON.stringify({
        event: "creator_media_orphan_candidate",
        objectAgeHours: Math.floor((Date.now() - object.LastModified.getTime()) / 3_600_000),
        deletionEnabled: ORPHAN_DELETE_ENABLED
      }));
      if (ORPHAN_DELETE_ENABLED) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }));
        deletedOrphans += 1;
      }
    }
    if (!listed.IsTruncated || !listed.NextContinuationToken) break;
    continuationToken = listed.NextContinuationToken;
  }

  // Check a bounded sample of READY assets. Missing objects are reported, never
  // auto-republished or silently deleted; operator review is required.
  const readyAssetSelect = {
    id: true,
    originalObjectKey: true,
    derivatives: { select: { id: true, objectKey: true } }
  };
  let readyAssets = await prisma.creatorMediaAsset.findMany({
    where: { status: "READY" },
    orderBy: { id: "asc" },
    skip: readyAssetOffset,
    take: 25,
    select: readyAssetSelect
  });
  if (readyAssets.length === 0 && readyAssetOffset > 0) {
    readyAssetOffset = 0;
    readyAssets = await prisma.creatorMediaAsset.findMany({
      where: { status: "READY" },
      orderBy: { id: "asc" },
      take: 25,
      select: readyAssetSelect
    });
  }
  readyAssetOffset += readyAssets.length;
  for (const asset of readyAssets) {
    const originalExists = await objectExists(asset.originalObjectKey);
    if (!originalExists) {
      missingOriginals += 1;
      console.error(JSON.stringify({ event: "creator_media_ready_original_missing", assetId: asset.id }));
    }
    for (const derivative of asset.derivatives) {
      const exists = await objectExists(derivative.objectKey);
      if (!exists) {
        missingDerivatives += 1;
        console.error(JSON.stringify({
          event: "creator_media_ready_derivative_missing",
          assetId: asset.id,
          derivativeId: derivative.id
        }));
      }
    }
  }

  console.log(JSON.stringify({
    event: "creator_media_reconciliation_complete",
    scannedObjects: scanned,
    orphanCandidates,
    deletedOrphans,
    missingOriginals,
    missingDerivatives,
    orphanDeletionEnabled: ORPHAN_DELETE_ENABLED,
    durationMs: Date.now() - startedAt
  }));
}

async function tick() {
  await cleanupAbandonedUploads();
  if (Date.now() - lastReconciliationAt >= RECONCILIATION_INTERVAL_MS) {
    lastReconciliationAt = Date.now();
    try { await reconcileStorage(); }
    catch (error) {
      console.error(JSON.stringify({ event: "creator_media_reconciliation_failed", message: error instanceof Error ? error.message : "unknown" }));
    }
  }
  // Only the worker holding the matching lease may advance or finish an asset.
  // Expired leases are failed for operator review; they are never stolen mid-process.
  const now = new Date();
  await prisma.creatorMediaAsset.updateMany({
    where: {
      status: { in: ["QUARANTINED", "SCANNING", "PROCESSING"] },
      OR: [
        { workerLeaseExpiresAt: { lt: now } },
        { workerLeaseExpiresAt: null, updatedAt: { lt: new Date(Date.now() - 45 * 60 * 1000) } }
      ]
    },
    data: {
      status: "PROCESSING_FAILED",
      processingErrorCode: "WORKER_LEASE_EXPIRED",
      workerLeaseToken: null,
      workerLeaseExpiresAt: null
    }
  });
  const candidates = await prisma.creatorMediaAsset.findMany({
    where: { status: "UPLOADED" }, orderBy: { uploadedAt: "asc" }, take: 3,
    select: { id: true, workerLeaseToken: true }
  });
  for (const candidate of candidates) {
    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + 45 * 60 * 1000);
    const claimed = await claimUploadedAsset(prisma, {
      assetId: candidate.id,
      leaseToken,
      leaseExpiresAt
    });
    if (!claimed) continue;
    const scanning = await prisma.creatorMediaAsset.updateMany({
      where: buildLeaseFenceWhere({ id: candidate.id, status: "QUARANTINED", token: leaseToken }),
      data: { status: "SCANNING" }
    });
    if (scanning.count) {
      const asset = await prisma.creatorMediaAsset.findFirst({
        where: buildLeaseFenceWhere({ id: candidate.id, status: "SCANNING", token: leaseToken })
      });
      if (asset) await processAsset(asset);
    }
  }
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopping = true; });
console.log(JSON.stringify({ event: "creator_media_worker_started", workerId: WORKER_ID }));
try {
  while (!stopping) {
    try { await tick(); }
    catch (error) { console.error(JSON.stringify({ event: "creator_media_worker_tick_failed", message: error instanceof Error ? error.message : "unknown" })); }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
} finally {
  await prisma.$disconnect();
  s3.destroy();
}

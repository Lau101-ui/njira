import "server-only";
import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  type ListPartsCommandOutput
} from "@aws-sdk/client-s3";
import { fileTypeFromBuffer } from "file-type";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES } from "@/server/creator-media-policy.mjs";

export const CREATOR_MEDIA_MULTIPART_PART_SIZE = CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES;
const PART_URL_TTL_SECONDS = 10 * 60;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing creator media storage configuration: ${name}`);
  return value;
}

export function creatorMediaStorageEnabled(): boolean {
  return process.env.NJIRA_CREATOR_MEDIA_UPLOADS_ENABLED === "true"
    && Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_CREATOR_MEDIA_ACCESS_KEY_ID
      && process.env.R2_CREATOR_MEDIA_SECRET_ACCESS_KEY && process.env.R2_CREATOR_MEDIA_BUCKET);
}

function getCreatorMediaStorage() {
  const accountId = required("R2_ACCOUNT_ID");
  const bucket = required("R2_CREATOR_MEDIA_BUCKET");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: required("R2_CREATOR_MEDIA_ACCESS_KEY_ID"),
      secretAccessKey: required("R2_CREATOR_MEDIA_SECRET_ACCESS_KEY")
    }
  });
  return { client, bucket };
}

/** Signs a fixed-size, fixed-content-type PUT to a server-generated quarantine key. */
export async function createCreatorMediaUploadUrl(input: {
  objectKey: string; contentType: string; contentLength: number; assetId: string;
}): Promise<{ url: string; expiresIn: number }> {
  const { client, bucket } = getCreatorMediaStorage();
  const expiresIn = PART_URL_TTL_SECONDS;
  const command = new PutObjectCommand({
    Bucket: bucket, Key: input.objectKey, ContentType: input.contentType,
    ContentLength: input.contentLength,
    Metadata: { assetid: input.assetId, pipeline: "creator-media-quarantine" },
    IfNoneMatch: "*"
  });
  return { url: await getSignedUrl(client, command, { expiresIn }), expiresIn };
}

/** Starts a server-owned multipart session; only the upload ID is persisted. */
export async function createCreatorMediaMultipartUpload(input: {
  objectKey: string; contentType: string; assetId: string;
}): Promise<string> {
  const { client, bucket } = getCreatorMediaStorage();
  const result = await client.send(new CreateMultipartUploadCommand({
    Bucket: bucket, Key: input.objectKey, ContentType: input.contentType,
    Metadata: { assetid: input.assetId, pipeline: "creator-media-quarantine" }
  }));
  if (!result.UploadId) throw new Error("CREATOR_MEDIA_MULTIPART_START_FAILED");
  return result.UploadId;
}

/** Returns a short-lived URL for exactly one part of the server-owned upload. */
export async function createCreatorMediaPartUploadUrl(input: {
  objectKey: string; uploadId: string; partNumber: number; contentLength: number;
}): Promise<{ url: string; expiresIn: number }> {
  const { client, bucket } = getCreatorMediaStorage();
  const expiresIn = PART_URL_TTL_SECONDS;
  const command = new UploadPartCommand({
    Bucket: bucket, Key: input.objectKey, UploadId: input.uploadId,
    PartNumber: input.partNumber, ContentLength: input.contentLength
  });
  return { url: await getSignedUrl(client, command, { expiresIn }), expiresIn };
}

/**
 * Completes only the exact expected part sequence. Parts and ETags are read from R2,
 * not trusted from the browser. R2 requires equal-sized non-final parts.
 */
export async function completeCreatorMediaMultipartUpload(input: {
  objectKey: string; uploadId: string; expectedSizeBytes: number; assetId: string;
}): Promise<void> {
  const { client, bucket } = getCreatorMediaStorage();
  const expectedPartCount = Math.ceil(input.expectedSizeBytes / CREATOR_MEDIA_MULTIPART_PART_SIZE);
  let listed;
  try {
    listed = await client.send(new ListPartsCommand({
      Bucket: bucket, Key: input.objectKey, UploadId: input.uploadId,
      MaxParts: 1000
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "NoSuchUpload") {
      const completed = await client.send(new HeadObjectCommand({
        Bucket: bucket, Key: input.objectKey
      })).catch(() => null);
      // A previous completion request may have succeeded before its DB update failed.
      // The route still performs full metadata, size, and signature verification.
      if (completed?.ContentLength === input.expectedSizeBytes && completed.Metadata?.assetid === input.assetId) return;
    }
    throw error;
  }
  const parts = listed.Parts ?? [];
  if (listed.IsTruncated || parts.length !== expectedPartCount) {
    throw new Error("CREATOR_MEDIA_MULTIPART_PARTS_INCOMPLETE");
  }

  let totalBytes = 0;
  const completedParts = [];
  for (let index = 0; index < expectedPartCount; index += 1) {
    const part = parts[index];
    const expectedPartNumber = index + 1;
    const expectedPartSize = index === expectedPartCount - 1
      ? input.expectedSizeBytes - CREATOR_MEDIA_MULTIPART_PART_SIZE * index
      : CREATOR_MEDIA_MULTIPART_PART_SIZE;
    if (part.PartNumber !== expectedPartNumber || part.Size !== expectedPartSize || !part.ETag) {
      throw new Error("CREATOR_MEDIA_MULTIPART_PARTS_INVALID");
    }
    totalBytes += part.Size;
    completedParts.push({ ETag: part.ETag, PartNumber: part.PartNumber });
  }
  if (totalBytes !== input.expectedSizeBytes) throw new Error("CREATOR_MEDIA_MULTIPART_SIZE_MISMATCH");

  try {
    await client.send(new CompleteMultipartUploadCommand({
      Bucket: bucket, Key: input.objectKey, UploadId: input.uploadId,
      MultipartUpload: { Parts: completedParts },
      IfNoneMatch: "*"
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "NoSuchUpload") {
      const completed = await client.send(new HeadObjectCommand({
        Bucket: bucket, Key: input.objectKey
      })).catch(() => null);
      if (completed?.ContentLength === input.expectedSizeBytes && completed.Metadata?.assetid === input.assetId) return;
    }
    throw error;
  }
}

/** List only fully uploaded parts whose sizes match the expected fixed-size layout. */
export async function listCreatorMediaMultipartParts(input: {
  objectKey: string; uploadId: string; expectedSizeBytes: number; assetId: string;
}): Promise<number[]> {
  const { client, bucket } = getCreatorMediaStorage();
  const expectedPartCount = Math.ceil(input.expectedSizeBytes / CREATOR_MEDIA_MULTIPART_PART_SIZE);
  let listed: ListPartsCommandOutput;
  try {
    listed = await client.send(new ListPartsCommand({
      Bucket: bucket, Key: input.objectKey, UploadId: input.uploadId, MaxParts: 1000
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "NoSuchUpload") {
      const completed = await client.send(new HeadObjectCommand({
        Bucket: bucket, Key: input.objectKey
      })).catch(() => null);
      if (completed?.ContentLength === input.expectedSizeBytes && completed.Metadata?.assetid === input.assetId) {
        return Array.from({ length: expectedPartCount }, (_, index) => index + 1);
      }
    }
    throw error;
  }
  if (listed.IsTruncated) throw new Error("CREATOR_MEDIA_MULTIPART_PART_LIST_TRUNCATED");
  const completed: number[] = [];
  for (const part of listed.Parts ?? []) {
    const number = part.PartNumber;
    if (!number || number < 1 || number > expectedPartCount) continue;
    const expectedSize = number === expectedPartCount
      ? input.expectedSizeBytes - CREATOR_MEDIA_MULTIPART_PART_SIZE * (number - 1)
      : CREATOR_MEDIA_MULTIPART_PART_SIZE;
    if (part.Size === expectedSize && part.ETag) completed.push(number);
  }
  return completed.sort((a, b) => a - b);
}

/** Abort an incomplete multipart session. The caller must verify ownership and token. */
export async function abortCreatorMediaMultipartUpload(input: {
  objectKey: string; uploadId: string;
}): Promise<void> {
  const { client, bucket } = getCreatorMediaStorage();
  try {
    await client.send(new AbortMultipartUploadCommand({
      Bucket: bucket, Key: input.objectKey, UploadId: input.uploadId
    }));
  } catch (error) {
    // The upload may already have expired or been completed by a racing request.
    if (!(error instanceof Error && error.name === "NoSuchUpload")) throw error;
  }
}

/** Delete a server-owned quarantine object during an explicit user abort. */
export async function deleteCreatorMediaQuarantineObject(objectKey: string): Promise<void> {
  const { client, bucket } = getCreatorMediaStorage();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
}

/** Sign a short-lived read for a derivative only after the caller has checked publication policy. */
export async function createCreatorMediaDerivativeUrl(objectKey: string): Promise<string> {
  if (!objectKey.startsWith("derivatives/creator-media/")) throw new Error("CREATOR_MEDIA_DERIVATIVE_KEY_INVALID");
  const { client, bucket } = getCreatorMediaStorage();
  return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { expiresIn: 20 * 60 });
}

/** Verify a completed quarantine object without downloading its full contents in Next.js. */
export async function inspectCreatorMediaObject(input: {
  objectKey: string; assetId: string; expectedSizeBytes: number; declaredContentType: string;
}): Promise<{ actualSizeBytes: number; detectedContentType: string }> {
  const { client, bucket } = getCreatorMediaStorage();
  const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: input.objectKey }));
  if (head.ContentLength !== input.expectedSizeBytes) throw new Error("CREATOR_MEDIA_SIZE_MISMATCH");
  if (head.Metadata?.assetid !== input.assetId) throw new Error("CREATOR_MEDIA_OBJECT_MISMATCH");
  if (head.ContentType !== input.declaredContentType) throw new Error("CREATOR_MEDIA_CONTENT_TYPE_MISMATCH");

  const sample = await client.send(new GetObjectCommand({
    Bucket: bucket, Key: input.objectKey, Range: "bytes=0-8191"
  }));
  if (!sample.Body) throw new Error("CREATOR_MEDIA_EMPTY_OBJECT");
  const bytes = await sample.Body.transformToByteArray();
  const detected = await fileTypeFromBuffer(bytes);
  if (!detected || detected.mime !== input.declaredContentType) {
    throw new Error("CREATOR_MEDIA_SIGNATURE_MISMATCH");
  }
  return { actualSizeBytes: head.ContentLength, detectedContentType: detected.mime };
}

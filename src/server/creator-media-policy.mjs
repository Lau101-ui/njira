export const CREATOR_MEDIA_LIMITS = Object.freeze({
  IMAGE: 25 * 1024 * 1024,
  VIDEO: 500 * 1024 * 1024,
  PDF: 50 * 1024 * 1024
});

export const CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024;

export function validateCreatorMediaAccountStorage({ reservedBytes, requestedBytes }) {
  if (typeof reservedBytes !== "bigint" || typeof requestedBytes !== "bigint" || reservedBytes < 0n || requestedBytes <= 0n) return { ok: false, code: "INVALID_STORAGE_QUOTA" };
  if (reservedBytes + requestedBytes > BigInt(CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES)) return { ok: false, code: "ACCOUNT_STORAGE_LIMIT_REACHED" };
  return { ok: true, remainingBytes: BigInt(CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES) - reservedBytes - requestedBytes };
}

export const CREATOR_MEDIA_PROJECT_LIMITS = Object.freeze({
  images: 20,
  videos: 3,
  total: 23
});

export const CREATOR_MEDIA_UPLOAD_TTL_MS = 15 * 60 * 1000;
export const CREATOR_MEDIA_MULTIPART_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export const CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES = 16 * 1024 * 1024;

export function getCreatorMediaMultipartPartCount(expectedSizeBytes) {
  if (!Number.isSafeInteger(expectedSizeBytes) || expectedSizeBytes <= 0) return 0;
  return Math.ceil(expectedSizeBytes / CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES);
}

export function getCreatorMediaMultipartPartSize(expectedSizeBytes, partNumber) {
  const partCount = getCreatorMediaMultipartPartCount(expectedSizeBytes);
  if (!partCount || !Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > partCount) return 0;
  return partNumber === partCount
    ? expectedSizeBytes - CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES * (partNumber - 1)
    : CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES;
}

const MIME_BY_TYPE = Object.freeze({
  IMAGE: new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]),
  VIDEO: new Set(["video/mp4", "video/webm", "video/quicktime"]),
  PDF: new Set(["application/pdf"])
});

export const CREATOR_MEDIA_TRANSITIONS = Object.freeze({
  INITIATED: new Set(["UPLOADED", "REJECTED", "DELETED"]),
  UPLOADED: new Set(["QUARANTINED", "REJECTED", "DELETED"]),
  QUARANTINED: new Set(["SCANNING", "REJECTED", "DELETED"]),
  SCANNING: new Set(["PROCESSING", "REJECTED", "PROCESSING_FAILED"]),
  PROCESSING: new Set(["READY", "REJECTED", "PROCESSING_FAILED"]),
  READY: new Set(["DELETED"]),
  REJECTED: new Set(["DELETED"]),
  PROCESSING_FAILED: new Set(["DELETED"]),
  DELETED: new Set()
});

export function validateCreatorMediaUpload({ type, declaredContentType, expectedSizeBytes }) {
  if (!Object.hasOwn(CREATOR_MEDIA_LIMITS, type)) {
    return { ok: false, code: "UNSUPPORTED_MEDIA_TYPE" };
  }
  if (typeof declaredContentType !== "string" || !MIME_BY_TYPE[type].has(declaredContentType.toLowerCase())) {
    return { ok: false, code: "UNSUPPORTED_CONTENT_TYPE" };
  }
  if (!Number.isSafeInteger(expectedSizeBytes) || expectedSizeBytes <= 0) {
    return { ok: false, code: "INVALID_FILE_SIZE" };
  }
  if (expectedSizeBytes > CREATOR_MEDIA_LIMITS[type]) {
    return { ok: false, code: "FILE_TOO_LARGE" };
  }
  return { ok: true, maxBytes: CREATOR_MEDIA_LIMITS[type] };
}

export function validateCreatorProjectMediaCounts({ imageCount, videoCount, totalCount }) {
  if (![imageCount, videoCount, totalCount].every(Number.isSafeInteger)
    || imageCount < 0 || videoCount < 0 || totalCount < 0
    || totalCount < imageCount + videoCount) {
    return { ok: false, code: "INVALID_MEDIA_COUNTS" };
  }
  if (imageCount >= CREATOR_MEDIA_PROJECT_LIMITS.images
    || videoCount >= CREATOR_MEDIA_PROJECT_LIMITS.videos
    || totalCount >= CREATOR_MEDIA_PROJECT_LIMITS.total) {
    return { ok: false, code: "PROJECT_MEDIA_LIMIT_REACHED" };
  }
  return { ok: true };
}

export function canTransitionCreatorMediaStatus(from, to) {
  return Object.hasOwn(CREATOR_MEDIA_TRANSITIONS, from)
    && CREATOR_MEDIA_TRANSITIONS[from].has(to);
}

export function assertCreatorMediaStatusTransition(from, to) {
  if (!canTransitionCreatorMediaStatus(from, to)) {
    throw new Error("CREATOR_MEDIA_INVALID_STATUS_TRANSITION");
  }
}

export function canPublishCreatorPortfolioProject({ readyMediaCount }) {
  return Number.isSafeInteger(readyMediaCount) && readyMediaCount > 0;
}

const PUBLIC_DERIVATIVE_VARIANTS = Object.freeze({
  IMAGE: new Set(["card", "detail"]),
  VIDEO: new Set(["playback", "poster"]),
  PDF: new Set(["preview"])
});

export function canServeCreatorMediaDerivative({ status, visibility, projectPublished, creatorActive, type, variant }) {
  return status === "READY"
    && visibility === "PUBLIC"
    && projectPublished === true
    && creatorActive === true
    && Object.hasOwn(PUBLIC_DERIVATIVE_VARIANTS, type)
    && PUBLIC_DERIVATIVE_VARIANTS[type].has(variant);
}

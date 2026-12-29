import test from "node:test";
import assert from "node:assert/strict";
import {
  CREATOR_MEDIA_LIMITS,
  CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES,
  validateCreatorMediaAccountStorage,
  CREATOR_MEDIA_MULTIPART_UPLOAD_TTL_MS,
  validateCreatorMediaUpload,
  validateCreatorProjectMediaCounts,
  canTransitionCreatorMediaStatus,
  CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES,
  getCreatorMediaMultipartPartCount,
  getCreatorMediaMultipartPartSize
} from "./creator-media-policy.mjs";

test("accepts high-quality image, video and PDF sizes within proposed limits", () => {
  assert.equal(validateCreatorMediaUpload({ type: "IMAGE", declaredContentType: "image/jpeg", expectedSizeBytes: CREATOR_MEDIA_LIMITS.IMAGE }).ok, true);
  assert.equal(validateCreatorMediaUpload({ type: "VIDEO", declaredContentType: "video/mp4", expectedSizeBytes: CREATOR_MEDIA_LIMITS.VIDEO }).ok, true);
  assert.equal(validateCreatorMediaUpload({ type: "PDF", declaredContentType: "application/pdf", expectedSizeBytes: CREATOR_MEDIA_LIMITS.PDF }).ok, true);
});

test("rejects unsupported types, MIME mismatches and invalid sizes", () => {
  assert.equal(validateCreatorMediaUpload({ type: "IMAGE", declaredContentType: "image/svg+xml", expectedSizeBytes: 10 }).code, "UNSUPPORTED_CONTENT_TYPE");
  assert.equal(validateCreatorMediaUpload({ type: "VIDEO", declaredContentType: "image/jpeg", expectedSizeBytes: 10 }).code, "UNSUPPORTED_CONTENT_TYPE");
  assert.equal(validateCreatorMediaUpload({ type: "IMAGE", declaredContentType: "image/png", expectedSizeBytes: 0 }).code, "INVALID_FILE_SIZE");
  assert.equal(validateCreatorMediaUpload({ type: "IMAGE", declaredContentType: "image/png", expectedSizeBytes: Number.MAX_SAFE_INTEGER + 1 }).code, "INVALID_FILE_SIZE");
  assert.equal(validateCreatorMediaUpload({ type: "VIDEO", declaredContentType: "video/mp4", expectedSizeBytes: CREATOR_MEDIA_LIMITS.VIDEO + 1 }).code, "FILE_TOO_LARGE");
  assert.equal(validateCreatorMediaUpload({ type: "ARCHIVE", declaredContentType: "application/zip", expectedSizeBytes: 100 }).code, "UNSUPPORTED_MEDIA_TYPE");
});

test("enforces project media counts without allowing negative or inconsistent counts", () => {
  assert.equal(validateCreatorProjectMediaCounts({ imageCount: 19, videoCount: 2, totalCount: 21 }).ok, true);
  assert.equal(validateCreatorProjectMediaCounts({ imageCount: 20, videoCount: 0, totalCount: 20 }).code, "PROJECT_MEDIA_LIMIT_REACHED");
  assert.equal(validateCreatorProjectMediaCounts({ imageCount: 0, videoCount: 3, totalCount: 3 }).code, "PROJECT_MEDIA_LIMIT_REACHED");
  assert.equal(validateCreatorProjectMediaCounts({ imageCount: -1, videoCount: 0, totalCount: 0 }).code, "INVALID_MEDIA_COUNTS");
  assert.equal(validateCreatorProjectMediaCounts({ imageCount: 2, videoCount: 2, totalCount: 3 }).code, "INVALID_MEDIA_COUNTS");
});

test("allows only explicit safe processing transitions", () => {
  assert.equal(canTransitionCreatorMediaStatus("INITIATED", "UPLOADED"), true);
  assert.equal(canTransitionCreatorMediaStatus("SCANNING", "PROCESSING"), true);
  assert.equal(canTransitionCreatorMediaStatus("PROCESSING", "READY"), true);
  assert.equal(canTransitionCreatorMediaStatus("INITIATED", "READY"), false);
  assert.equal(canTransitionCreatorMediaStatus("REJECTED", "READY"), false);
  assert.equal(canTransitionCreatorMediaStatus("READY", "SCANNING"), false);
});

test("splits a 500 MiB video into equal resumable parts with a valid final part", () => {
  const size = CREATOR_MEDIA_LIMITS.VIDEO;
  const count = getCreatorMediaMultipartPartCount(size);
  assert.equal(count, 32);
  assert.equal(getCreatorMediaMultipartPartSize(size, 1), CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES);
  assert.equal(getCreatorMediaMultipartPartSize(size, 31), CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES);
  assert.equal(getCreatorMediaMultipartPartSize(size, 32), 4 * 1024 * 1024);
  assert.equal(getCreatorMediaMultipartPartSize(size, 33), 0);
});

test("rejects invalid multipart sizes and part numbers", () => {
  assert.equal(getCreatorMediaMultipartPartCount(0), 0);
  assert.equal(getCreatorMediaMultipartPartCount(Number.MAX_SAFE_INTEGER + 1), 0);
  assert.equal(getCreatorMediaMultipartPartSize(10 * 1024 * 1024, 0), 0);
  assert.equal(getCreatorMediaMultipartPartSize(10 * 1024 * 1024, 3), 0);
});

test("keeps resumable video intents open for a day on slower connections", () => {
  assert.equal(CREATOR_MEDIA_MULTIPART_UPLOAD_TTL_MS, 24 * 60 * 60 * 1000);
});

import { canPublishCreatorPortfolioProject, canServeCreatorMediaDerivative } from "./creator-media-policy.mjs";

test("portfolio projects require at least one ready media asset to publish", () => {
  assert.equal(canPublishCreatorPortfolioProject({ readyMediaCount: 1 }), true);
  assert.equal(canPublishCreatorPortfolioProject({ readyMediaCount: 0 }), false);
  assert.equal(canPublishCreatorPortfolioProject({ readyMediaCount: -1 }), false);
  assert.equal(canPublishCreatorPortfolioProject({ readyMediaCount: 1.5 }), false);
});

test("public derivatives require ready, public media in a published project owned by an active creator", () => {
  const base = { status: "READY", visibility: "PUBLIC", projectPublished: true, creatorActive: true, type: "IMAGE", variant: "card" };
  assert.equal(canServeCreatorMediaDerivative(base), true);
  assert.equal(canServeCreatorMediaDerivative({ ...base, status: "PROCESSING" }), false);
  assert.equal(canServeCreatorMediaDerivative({ ...base, visibility: "PRIVATE" }), false);
  assert.equal(canServeCreatorMediaDerivative({ ...base, projectPublished: false }), false);
  assert.equal(canServeCreatorMediaDerivative({ ...base, creatorActive: false }), false);
  assert.equal(canServeCreatorMediaDerivative({ ...base, variant: "original" }), false);
  assert.equal(canServeCreatorMediaDerivative({ ...base, type: "VIDEO", variant: "playback" }), true);
  assert.equal(canServeCreatorMediaDerivative({ ...base, type: "PDF", variant: "preview" }), true);
});


test("enforces aggregate creator storage reservations", () => {
  const cap = BigInt(CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES);
  assert.equal(validateCreatorMediaAccountStorage({ reservedBytes: cap - 100n, requestedBytes: 100n }).ok, true);
  assert.equal(validateCreatorMediaAccountStorage({ reservedBytes: cap - 99n, requestedBytes: 100n }).code, "ACCOUNT_STORAGE_LIMIT_REACHED");
  assert.equal(validateCreatorMediaAccountStorage({ reservedBytes: -1n, requestedBytes: 1n }).code, "INVALID_STORAGE_QUOTA");
  assert.equal(validateCreatorMediaAccountStorage({ reservedBytes: 0n, requestedBytes: 0n }).code, "INVALID_STORAGE_QUOTA");
});

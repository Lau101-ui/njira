import test from "node:test";
import assert from "node:assert/strict";
import {
  CREATOR_MEDIA_LIMITS,
  validateCreatorMediaUpload,
  validateCreatorProjectMediaCounts,
  canTransitionCreatorMediaStatus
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

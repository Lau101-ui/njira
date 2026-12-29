import test from "node:test";
import assert from "node:assert/strict";
import { cleanupDeletedCreatorMediaAsset } from "./worker-cleanup.mjs";

function mockDb() {
  const state = { marker: "MEDIA_DELETE_PENDING", derivativeRows: 2, storageUploadId: "upload-1" };
  return {
    state,
    async $transaction(fn) {
      return fn({
        creatorMediaDerivative: { async deleteMany() { state.derivativeRows = 0; return { count: 2 }; } },
        creatorMediaAsset: {
          async updateMany({ where, data }) {
            if (where.id !== "asset-1" || !["DELETED", "REJECTED"].includes(where.status) || where.processingErrorCode !== state.marker) return { count: 0 };
            state.marker = data.processingErrorCode;
            state.storageUploadId = data.storageUploadId;
            return { count: 1 };
          }
        }
      });
    }
  };
}

test("cleanup aborts multipart, deletes all objects, then clears DB marker", async () => {
  const db = mockDb();
  const calls = [];
  const result = await cleanupDeletedCreatorMediaAsset({
    db,
    asset: { id: "asset-1", status: "DELETED", processingErrorCode: "MEDIA_DELETE_PENDING", originalObjectKey: "quarantine/original", storageUploadId: "upload-1", derivatives: [{ objectKey: "derivatives/thumb" }, { objectKey: "derivatives/card" }] },
    abortMultipart: async ({ uploadId }) => calls.push(["abort", uploadId]),
    deleteObject: async (key) => calls.push(["delete", key])
  });
  assert.deepEqual(calls, [["abort", "upload-1"], ["delete", "quarantine/original"], ["delete", "derivatives/thumb"], ["delete", "derivatives/card"]]);
  assert.equal(result.deletedObjectCount, 3);
  assert.equal(result.databaseFinalised, true);
  assert.equal(db.state.derivativeRows, 0);
  assert.equal(db.state.marker, null);
  assert.equal(db.state.storageUploadId, null);
});

test("failed object deletion preserves cleanup marker and derivative rows for retry", async () => {
  const db = mockDb();
  await assert.rejects(cleanupDeletedCreatorMediaAsset({
    db,
    asset: { id: "asset-1", status: "DELETED", processingErrorCode: "MEDIA_DELETE_PENDING", originalObjectKey: "quarantine/original", derivatives: [{ objectKey: "derivatives/thumb" }] },
    deleteObject: async (key) => { if (key === "derivatives/thumb") throw new Error("storage unavailable"); }
  }), /storage unavailable/);
  assert.equal(db.state.marker, "MEDIA_DELETE_PENDING");
  assert.equal(db.state.derivativeRows, 2);
});

test("cleanup rejects assets without a recognised pending marker", async () => {
  await assert.rejects(cleanupDeletedCreatorMediaAsset({
    db: mockDb(), asset: { id: "asset-1", status: "DELETED", processingErrorCode: null, originalObjectKey: "key" },
    deleteObject: async () => {}
  }), /MEDIA_CLEANUP_NOT_PENDING/);
});


test("a stale cleanup worker cannot clear derivative rows after another worker finalises", async () => {
  const db = mockDb();
  db.state.marker = null;
  const deleted = [];
  const result = await cleanupDeletedCreatorMediaAsset({
    db,
    asset: {
      id: "asset-1", status: "DELETED", processingErrorCode: "MEDIA_DELETE_PENDING",
      originalObjectKey: "quarantine/original",
      derivatives: [{ objectKey: "derivatives/thumb" }]
    },
    deleteObject: async (key) => deleted.push(key)
  });
  assert.deepEqual(deleted, ["quarantine/original", "derivatives/thumb"]);
  assert.equal(result.databaseFinalised, false);
  assert.equal(db.state.derivativeRows, 2);
});

test("rejected originals are cleaned while preserving the rejection state", async () => {
  const db = mockDb();
  db.state.marker = "REJECTED_CLEANUP_PENDING";
  const deleted = [];
  const result = await cleanupDeletedCreatorMediaAsset({
    db,
    asset: {
      id: "asset-1", status: "REJECTED", processingErrorCode: "REJECTED_CLEANUP_PENDING",
      originalObjectKey: "quarantine/rejected-original", derivatives: []
    },
    deleteObject: async (key) => deleted.push(key)
  });
  assert.deepEqual(deleted, ["quarantine/rejected-original"]);
  assert.equal(result.databaseFinalised, true);
  assert.equal(db.state.marker, null);
});

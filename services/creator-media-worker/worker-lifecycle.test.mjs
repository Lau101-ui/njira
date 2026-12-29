import test from "node:test";
import assert from "node:assert/strict";
import { claimUploadedAsset } from "./worker-lifecycle.mjs";

function atomicAssetDb(initial = {}) {
  const asset = {
    id: "asset-1",
    status: "UPLOADED",
    workerLeaseToken: null,
    workerLeaseExpiresAt: null,
    ...initial
  };
  return {
    asset,
    creatorMediaAsset: {
      async updateMany({ where, data }) {
        // No await between predicate and mutation: models one atomic conditional
        // database UPDATE for deterministic unit testing.
        if (asset.id !== where.id || asset.status !== where.status) return { count: 0 };
        Object.assign(asset, data);
        return { count: 1 };
      }
    }
  };
}

test("only one of two competing workers can claim an uploaded asset", async () => {
  const db = atomicAssetDb();
  const expires = new Date("2026-12-29T15:45:00.000Z");
  const [first, second] = await Promise.all([
    claimUploadedAsset(db, { assetId: "asset-1", leaseToken: "worker-a", leaseExpiresAt: expires }),
    claimUploadedAsset(db, { assetId: "asset-1", leaseToken: "worker-b", leaseExpiresAt: expires })
  ]);
  assert.equal(Number(first) + Number(second), 1);
  assert.equal(db.asset.status, "QUARANTINED");
  assert.ok(["worker-a", "worker-b"].includes(db.asset.workerLeaseToken));
});

test("a claim cannot take an asset that has been deleted", async () => {
  const db = atomicAssetDb({ status: "DELETED" });
  const claimed = await claimUploadedAsset(db, {
    assetId: "asset-1",
    leaseToken: "worker-a",
    leaseExpiresAt: new Date("2026-12-29T15:45:00.000Z")
  });
  assert.equal(claimed, false);
  assert.equal(db.asset.status, "DELETED");
  assert.equal(db.asset.workerLeaseToken, null);
});

test("claim helper rejects malformed lease inputs", async () => {
  const db = atomicAssetDb();
  await assert.rejects(claimUploadedAsset(db, {
    assetId: "", leaseToken: "worker-a", leaseExpiresAt: new Date()
  }), /asset id/);
  await assert.rejects(claimUploadedAsset(db, {
    assetId: "asset-1", leaseToken: "", leaseExpiresAt: new Date()
  }), /lease token/);
  await assert.rejects(claimUploadedAsset(db, {
    assetId: "asset-1", leaseToken: "worker-a", leaseExpiresAt: new Date("invalid")
  }), /lease expiry/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { cleanupUploadedObjects, expectedDerivativeVariants, persistReadyDerivatives } from "./worker-finalization.mjs";

function records(variants) {
  return variants.map((variant) => ({
    assetId: "asset-1", variant, objectKey: `derivatives/${variant}`,
    contentType: "image/webp", sizeBytes: 10n
  }));
}

function fakeTransaction({ readyCount = 1, failUpsertAt = -1 } = {}) {
  const state = { upserts: [], readyCalls: 0 };
  return {
    state,
    creatorMediaDerivative: {
      async upsert(input) {
        if (state.upserts.length === failUpsertAt) throw new Error("DB_WRITE_FAILED");
        state.upserts.push(input);
      }
    },
    creatorMediaAsset: {
      async updateMany() {
        state.readyCalls += 1;
        return { count: readyCount };
      }
    }
  };
}

test("declares the complete derivative set for each supported media type", () => {
  assert.deepEqual(expectedDerivativeVariants("IMAGE"), ["thumb", "card", "detail"]);
  assert.deepEqual(expectedDerivativeVariants("VIDEO"), ["playback", "poster"]);
  assert.deepEqual(expectedDerivativeVariants("PDF"), ["preview"]);
  assert.throws(() => expectedDerivativeVariants("UNKNOWN"), /MEDIA_TYPE_UNSUPPORTED/);
});

test("does not mark READY when any required derivative is missing", async () => {
  const tx = fakeTransaction();
  await assert.rejects(
    persistReadyDerivatives(tx, {
      assetId: "asset-1", leaseWhere: {}, expectedVariants: ["thumb", "card", "detail"],
      records: records(["thumb", "card"]), processedAt: new Date()
    }),
    /DERIVATIVE_SET_INCOMPLETE/
  );
  assert.equal(tx.state.upserts.length, 0);
  assert.equal(tx.state.readyCalls, 0);
});

test("does not mark READY when derivative variants are duplicated", async () => {
  const tx = fakeTransaction();
  await assert.rejects(
    persistReadyDerivatives(tx, {
      assetId: "asset-1", leaseWhere: {}, expectedVariants: ["thumb", "card"],
      records: records(["thumb", "thumb"]), processedAt: new Date()
    }),
    /DERIVATIVE_SET_INCOMPLETE/
  );
  assert.equal(tx.state.readyCalls, 0);
});

test("writes all derivative records before the READY transition", async () => {
  const tx = fakeTransaction();
  await persistReadyDerivatives(tx, {
    assetId: "asset-1", leaseWhere: { id: "asset-1" },
    expectedVariants: ["thumb", "card", "detail"],
    records: records(["thumb", "card", "detail"]), processedAt: new Date()
  });
  assert.equal(tx.state.upserts.length, 3);
  assert.equal(tx.state.readyCalls, 1);
});

test("a derivative database failure prevents the READY transition", async () => {
  const tx = fakeTransaction({ failUpsertAt: 1 });
  await assert.rejects(
    persistReadyDerivatives(tx, {
      assetId: "asset-1", leaseWhere: {},
      expectedVariants: ["thumb", "card", "detail"],
      records: records(["thumb", "card", "detail"])
    }),
    /DB_WRITE_FAILED/
  );
  assert.equal(tx.state.readyCalls, 0);
});

test("a lost lease prevents the READY transition", async () => {
  const tx = fakeTransaction({ readyCount: 0 });
  await assert.rejects(
    persistReadyDerivatives(tx, {
      assetId: "asset-1", leaseWhere: {},
      expectedVariants: ["preview"], records: records(["preview"])
    }),
    /ASSET_STATE_CHANGED/
  );
  assert.equal(tx.state.readyCalls, 1);
});

test("cleanup deduplicates keys and reports objects that failed deletion", async () => {
  const attempted = [];
  const failed = await cleanupUploadedObjects(
    ["a", "b", "a"],
    async (key) => {
      attempted.push(key);
      if (key === "b") throw new Error("R2_UNAVAILABLE");
    }
  );
  assert.deepEqual(attempted.sort(), ["a", "b"]);
  assert.deepEqual(failed, ["b"]);
});

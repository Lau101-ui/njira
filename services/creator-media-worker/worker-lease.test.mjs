import test from "node:test";
import assert from "node:assert/strict";
import { buildLeaseFenceWhere } from "./worker-lease.mjs";

test("lease fence binds asset, status, token and a strict future expiry", () => {
  const now = new Date("2026-12-29T10:00:00.000Z");
  assert.deepEqual(buildLeaseFenceWhere({
    id: "asset-1", status: "PROCESSING", token: "lease-a", now
  }), {
    id: "asset-1",
    status: "PROCESSING",
    workerLeaseToken: "lease-a",
    workerLeaseExpiresAt: { gt: now }
  });
});

test("lease fence supports only the worker's active states", () => {
  const now = new Date("2026-12-29T10:00:00.000Z");
  const where = buildLeaseFenceWhere({
    id: "asset-1", status: ["SCANNING", "PROCESSING"], token: "lease-a", now
  });
  assert.deepEqual(where.status, { in: ["SCANNING", "PROCESSING"] });
  assert.equal(where.workerLeaseToken, "lease-a");
  assert.deepEqual(where.workerLeaseExpiresAt, { gt: now });
});

test("lease fence rejects missing or malformed identity and expiry inputs", () => {
  const valid = { id: "asset-1", status: "PROCESSING", token: "lease-a" };
  assert.throws(() => buildLeaseFenceWhere({ ...valid, token: "" }), /lease token/);
  assert.throws(() => buildLeaseFenceWhere({ ...valid, id: "" }), /asset id/);
  assert.throws(() => buildLeaseFenceWhere({ ...valid, status: [] }), /status/);
  assert.throws(() => buildLeaseFenceWhere({ ...valid, now: new Date("invalid") }), /valid lease-check time/);
});

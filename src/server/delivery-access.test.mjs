import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDeliveryFileAccess } from "./delivery-access.mjs";

const validFile = {
  scanStatus: "CLEAN",
  briefStatus: "AWARDED",
  creatorUserId: "creator-1",
  clientId: "client-1"
};

test("allows the assigned creator to download a clean awarded-project file", () => {
  assert.equal(evaluateDeliveryFileAccess(validFile, "creator-1"), "ALLOW");
});

test("allows the owning client to download a clean awarded-project file", () => {
  assert.equal(evaluateDeliveryFileAccess(validFile, "client-1"), "ALLOW");
});

test("denies unrelated accounts", () => {
  assert.equal(evaluateDeliveryFileAccess(validFile, "other-user"), "FORBIDDEN");
});

test("does not disclose missing, unscanned or non-awarded files", () => {
  assert.equal(evaluateDeliveryFileAccess(null, "creator-1"), "NOT_FOUND");
  assert.equal(evaluateDeliveryFileAccess({ ...validFile, scanStatus: "PENDING" }, "creator-1"), "NOT_FOUND");
  assert.equal(evaluateDeliveryFileAccess({ ...validFile, scanStatus: "INFECTED" }, "creator-1"), "NOT_FOUND");
  assert.equal(evaluateDeliveryFileAccess({ ...validFile, briefStatus: "OPEN" }, "creator-1"), "NOT_FOUND");
});

import test from "node:test";
import assert from "node:assert/strict";
import { safeOriginalName } from "./delivery-filename.mjs";

test("removes header delimiters and path separators", () => {
  assert.equal(safeOriginalName('..\\..\\report"; filename=evil.pdf'), ".._.._report__ filename=evil.pdf");
});

test("normalizes unicode and replaces non-ASCII characters", () => {
  assert.equal(safeOriginalName("résumé_日本語.pdf"), "r_sum______.pdf");
});

test("replaces control characters and percent signs", () => {
  assert.equal(safeOriginalName("file%0d%0a\\r\\n.pdf"), "file_0d_0a_r_n.pdf");
});

test("falls back for empty and dot-only names", () => {
  assert.equal(safeOriginalName(""), "delivery-file");
  assert.equal(safeOriginalName(".."), "delivery-file");
  assert.equal(safeOriginalName("."), "delivery-file");
});

test("caps the resulting filename length", () => {
  assert.equal(safeOriginalName("a".repeat(200)).length, 120);
});

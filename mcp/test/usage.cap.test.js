import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CAPS, computePct, recalibrateCap } from "../modules/usage.js";

test("DEFAULT_CAPS has Max-plan caps for all three windows", () => {
  assert.ok(DEFAULT_CAPS["5h"]  > 0);
  assert.ok(DEFAULT_CAPS["24h"] > DEFAULT_CAPS["5h"]);
  assert.ok(DEFAULT_CAPS["7d"]  > DEFAULT_CAPS["24h"]);
});

test("computePct returns total/cap*100 rounded to 2 decimals", () => {
  assert.equal(computePct(50, 200), 25.00);
  assert.equal(computePct(33, 100), 33.00);
  assert.equal(computePct(1, 3),    33.33);
});

test("computePct returns 0 if cap is 0 or missing", () => {
  assert.equal(computePct(100, 0),    0);
  assert.equal(computePct(100, null), 0);
});

test("recalibrateCap back-solves cap from observed pct", () => {
  // observed 90% with 9000 tokens used → real cap is 10000
  assert.equal(recalibrateCap(9000, 90), 10000);
  // observed 50% with 500 → cap is 1000
  assert.equal(recalibrateCap(500, 50), 1000);
});

test("recalibrateCap returns null for invalid inputs", () => {
  assert.equal(recalibrateCap(0, 90),    null);
  assert.equal(recalibrateCap(100, 0),   null);
  assert.equal(recalibrateCap(100, 101), null);
  assert.equal(recalibrateCap(100, -1),  null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { tallyWindows } from "../modules/usage.js";

const NOW = new Date("2026-04-08T12:00:00.000Z");

function ev(minutesAgo, total) {
  return {
    ts: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
    total,
    input_tokens: 0, cache_creation: 0, cache_read: 0, output_tokens: total,
    model: "claude-opus-4-6",
  };
}

test("tallyWindows sums tokens inside each window and excludes older events", () => {
  const events = [
    ev(10,   100),    // inside 5h, 24h, 7d
    ev(60,   200),    // inside 5h, 24h, 7d
    ev(60*4, 400),    // inside 5h (240m), 24h, 7d
    ev(60*6, 800),    // outside 5h, inside 24h, 7d
    ev(60*30, 1600),  // outside 24h, inside 7d
    ev(60*24*8, 3200) // outside everything
  ];
  const totals = tallyWindows(events, NOW);
  assert.equal(totals["5h"],  700);
  assert.equal(totals["24h"], 1500);
  assert.equal(totals["7d"],  3100);
});

test("tallyWindows returns zeros for empty input", () => {
  const totals = tallyWindows([], NOW);
  assert.deepEqual(totals, { "5h": 0, "24h": 0, "7d": 0 });
});

test("tallyWindows boundary: event exactly at window edge is excluded", () => {
  const events = [ev(300, 500)]; // 300 min = 5h exactly
  const totals = tallyWindows(events, NOW);
  assert.equal(totals["5h"],  0);
  assert.equal(totals["24h"], 500);
});

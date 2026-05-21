import { test } from "node:test";
import assert from "node:assert/strict";
import { extractPctFromMessage } from "../modules/notification.js";

test("extractPctFromMessage parses '85%' from a session-limit warning", () => {
  assert.equal(extractPctFromMessage("You've reached 85% of your session limit"), 85);
  assert.equal(extractPctFromMessage("Heads up: 92% of weekly quota used"), 92);
  assert.equal(extractPctFromMessage("Approaching the 5h limit (97%)"),     97);
});

test("extractPctFromMessage returns null when no pct present", () => {
  assert.equal(extractPctFromMessage("Welcome to Claude Code"), null);
  assert.equal(extractPctFromMessage(""), null);
});

test("extractPctFromMessage detects window from text", () => {
  // detection helper is the second tuple element
  const r = extractPctFromMessage("85% of your 5-hour limit", { withWindow: true });
  assert.equal(r.pct, 85);
  assert.equal(r.window, "5h");
  const r2 = extractPctFromMessage("You've used 70% of your weekly limit", { withWindow: true });
  assert.equal(r2.window, "7d");
  const r3 = extractPctFromMessage("80% of daily quota", { withWindow: true });
  assert.equal(r3.window, "24h");
});

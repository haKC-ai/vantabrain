import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../modules/router.js";

const HEALTHY = { "5h": 50, "24h": 40, "7d": 30 };
const HOT_5H  = { "5h": 91, "24h": 50, "7d": 40 };
const HOT_24H = { "5h": 50, "24h": 92, "7d": 60 };
const HOT_7D  = { "5h": 30, "24h": 60, "7d": 90 };

function state(activeName, accounts, policy = "code") {
  return { activeName, accounts, policy, threshold: 90 };
}

test("decide → 'continue' when healthy", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HEALTHY },
    "claude-max-2": { kind: "claude-oauth", windows: HEALTHY },
  });
  const d = decide(s);
  assert.equal(d.action, "continue");
});

test("decide → 'handoff' to other claude when active 5h ≥ 90", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HOT_5H },
    "claude-max-2": { kind: "claude-oauth", windows: HEALTHY },
  });
  const d = decide(s);
  assert.equal(d.action, "handoff");
  assert.equal(d.target, "claude-max-2");
  assert.match(d.reason, /5h/);
});

test("decide → 'handoff' on 24h trigger", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HOT_24H },
    "claude-max-2": { kind: "claude-oauth", windows: HEALTHY },
  });
  assert.equal(decide(s).action, "handoff");
});

test("decide → 'handoff' on 7d trigger", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HOT_7D },
    "claude-max-2": { kind: "claude-oauth", windows: HEALTHY },
  });
  assert.equal(decide(s).action, "handoff");
});

test("decide → 'recommend-gemini' when both claude accounts are hot", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HOT_5H },
    "claude-max-2": { kind: "claude-oauth", windows: HOT_5H },
    "gemini":       { kind: "gemini-api",   windows: {} },
  });
  const d = decide(s);
  assert.equal(d.action, "recommend-gemini");
});

test("decide → 'recommend-gemini' when policy is 'plan' regardless of usage", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HEALTHY },
    "gemini":       { kind: "gemini-api",   windows: {} },
  }, "plan");
  assert.equal(decide(s).action, "recommend-gemini");
});

test("decide ignores capped accounts when picking handoff target", () => {
  const s = state("claude-max-1", {
    "claude-max-1": { kind: "claude-oauth", windows: HOT_5H },
    "claude-max-2": { kind: "claude-oauth", windows: HEALTHY, state: "capped" },
  });
  // claude-max-2 is capped → no other claude → recommend gemini
  assert.equal(decide(s).action, "recommend-gemini");
});

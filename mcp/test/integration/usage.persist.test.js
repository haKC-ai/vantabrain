import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { isAvailable, query, closePool } from "../../db.js";
import { persistEvent, recomputeWindows, getWindows } from "../../modules/usage.js";

const USER_ID = "00000000-0000-0000-0000-000000000001";
const PROFILE = "test-profile-1";

beforeEach(async () => {
  if (!isAvailable()) return;
  await query(`DELETE FROM usage_events WHERE profile = $1`, [PROFILE]);
  await query(`DELETE FROM usage_windows WHERE profile = $1`, [PROFILE]);
});

after(async () => {
  if (!isAvailable()) return;
  await query(`DELETE FROM usage_events WHERE profile = $1`, [PROFILE]);
  await query(`DELETE FROM usage_windows WHERE profile = $1`, [PROFILE]);
  await closePool();
});

test("persistEvent inserts a row, dedupes on request_id", { skip: !isAvailable() }, async () => {
  const ev = {
    ts: new Date().toISOString(),
    model: "claude-opus-4-6",
    input_tokens: 10, cache_creation: 100, cache_read: 50, output_tokens: 20,
    service_tier: "standard",
    request_id: "req_test_dedupe",
    session_id: "sess-T",
    cwd: "/tmp/proj",
  };
  await persistEvent(USER_ID, PROFILE, ev);
  await persistEvent(USER_ID, PROFILE, ev);   // duplicate
  const r = await query(
    `SELECT COUNT(*)::int AS n FROM usage_events WHERE request_id = $1`,
    ["req_test_dedupe"]
  );
  assert.equal(r.rows[0].n, 1);
});

test("recomputeWindows writes 5h/24h/7d totals and pct", { skip: !isAvailable() }, async () => {
  // insert two recent events totalling 1500 tokens
  for (let i = 0; i < 2; i++) {
    await persistEvent(USER_ID, PROFILE, {
      ts: new Date().toISOString(),
      model: "claude-opus-4-6",
      input_tokens: 0, cache_creation: 0, cache_read: 0, output_tokens: 750,
      service_tier: "standard",
      request_id: `req_T${i}`,
      session_id: "sess-T",
      cwd: "/tmp/proj",
    });
  }
  await recomputeWindows(USER_ID, PROFILE);
  const w = await getWindows(USER_ID, PROFILE);
  assert.equal(w["5h"].total, 1500);
  assert.equal(w["24h"].total, 1500);
  assert.equal(w["7d"].total, 1500);
  assert.ok(w["5h"].pct > 0);
});

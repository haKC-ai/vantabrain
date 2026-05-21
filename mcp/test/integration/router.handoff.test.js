import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isAvailable, query, closePool } from "../../db.js";
import { handoff, loadState } from "../../modules/router.js";
import { useAccount } from "../../modules/accounts.js";

const USER_ID = "00000000-0000-0000-0000-000000000001";
const PENDING = path.join(os.homedir(), "VantaBrain", ".handoff-pending");

before(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING)) fs.unlinkSync(PENDING);
  await useAccount(USER_ID, "claude-max-1");
});

after(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING)) fs.unlinkSync(PENDING);
  await useAccount(USER_ID, "claude-max-1");
  await closePool();
});

test("loadState returns active + accounts + windows + policy", { skip: !isAvailable() }, async () => {
  const s = await loadState(USER_ID);
  assert.equal(s.activeName, "claude-max-1");
  assert.ok(s.accounts["claude-max-1"]);
  assert.ok(s.accounts["claude-max-2"]);
  assert.equal(s.policy, "code");
  assert.equal(s.threshold, 90);
});

test("handoff writes .handoff-pending and swaps active account", { skip: !isAvailable() }, async () => {
  const result = await handoff(USER_ID, {
    target: "claude-max-2",
    reason: "test:auto-90",
    priorSessionId: "sess-PRIOR",
    cwd: "/tmp/proj",
  });
  assert.equal(result.target, "claude-max-2");

  // .handoff-pending exists with the prior session id
  assert.ok(fs.existsSync(PENDING));
  const pending = JSON.parse(fs.readFileSync(PENDING, "utf8"));
  assert.equal(pending.prior_session_id, "sess-PRIOR");
  assert.equal(pending.cwd, "/tmp/proj");
  assert.equal(pending.reason, "test:auto-90");

  // active account swapped
  const r = await query(
    `SELECT account_name FROM active_account WHERE user_id = $1`,
    [USER_ID]
  );
  assert.equal(r.rows[0].account_name, "claude-max-2");
});

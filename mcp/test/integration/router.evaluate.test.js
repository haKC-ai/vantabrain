import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isAvailable, query, closePool } from "../../db.js";
import { evaluateAndAct, PENDING_FILE } from "../../modules/router.js";
import { useAccount } from "../../modules/accounts.js";

// Distinct USER_ID so this test does not race with router.handoff.test.js,
// which also mutates active_account for the shared seed user.
const USER_ID = "00000000-0000-0000-0000-0000000000e1";

before(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);
  // Seed isolated user + accounts so this test does not race with the
  // shared seed user in router.handoff.test.js (tests run in parallel).
  await query(
    `INSERT INTO users (id, email) VALUES ($1, 'router-eval-test@local')
     ON CONFLICT (id) DO NOTHING`,
    [USER_ID]
  );
  await query(
    `INSERT INTO accounts (user_id, name, kind, config_dir, state)
     VALUES ($1, 'claude-max-1', 'claude-oauth', '/tmp/claude-max-1', 'active'),
            ($1, 'claude-max-2', 'claude-oauth', '/tmp/claude-max-2', 'active'),
            ($1, 'gemini',       'gemini-api',   NULL,                'active')
     ON CONFLICT (user_id, name) DO NOTHING`,
    [USER_ID]
  );
  await useAccount(USER_ID, "claude-max-1");
  // Force claude-max-1 5h pct to 95
  await query(
    `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
     VALUES ($1, 'claude-max-1', '5h', 950, 1000, 95.00, NOW())
     ON CONFLICT (user_id, profile, "window")
     DO UPDATE SET total_tokens=950, cap_tokens=1000, pct=95.00, updated_at=NOW()`,
    [USER_ID]
  );
  // Make sure claude-max-2 windows are healthy
  for (const w of ["5h","24h","7d"]) {
    await query(
      `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
       VALUES ($1, 'claude-max-2', $2, 0, 1000, 0, NOW())
       ON CONFLICT (user_id, profile, "window") DO UPDATE SET pct=0, updated_at=NOW()`,
      [USER_ID, w]
    );
  }
});

after(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);
  await query(`DELETE FROM usage_windows WHERE profile IN ('claude-max-1','claude-max-2') AND user_id = $1`, [USER_ID]);
  await query(`DELETE FROM active_account WHERE user_id = $1`, [USER_ID]);
  await query(`DELETE FROM accounts WHERE user_id = $1`, [USER_ID]);
  await query(`DELETE FROM users WHERE id = $1`, [USER_ID]);
  await closePool();
});

test("evaluateAndAct triggers handoff when active is at 95%", { skip: !isAvailable() }, async () => {
  const result = await evaluateAndAct(USER_ID, {
    priorSessionId: "sess-EVAL",
    cwd: "/tmp/proj",
  });
  assert.equal(result.action, "handoff");
  assert.equal(result.target, "claude-max-2");
  assert.ok(fs.existsSync(PENDING_FILE));
});

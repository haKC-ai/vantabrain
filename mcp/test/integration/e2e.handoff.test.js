import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isAvailable, query, closePool } from "../../db.js";
import {
  startWatcher, stopWatcher, persistEvent, recomputeWindows,
} from "../../modules/usage.js";
import { useAccount } from "../../modules/accounts.js";
import { evaluateAndAct, PENDING_FILE } from "../../modules/router.js";

// Distinct USER_ID so this test does not race with the three other integration
// files that share 00000000-0000-0000-0000-000000000001. Mirrors the isolation
// pattern in router.evaluate.test.js (which uses ...e1).
const USER_ID = "00000000-0000-0000-0000-0000000000e2";

before(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);

  // Seed isolated user + two claude-oauth accounts.
  await query(
    `INSERT INTO users (id, email) VALUES ($1, 'router-e2e-test@local')
     ON CONFLICT (id) DO NOTHING`,
    [USER_ID]
  );
  await query(
    `INSERT INTO accounts (user_id, name, kind, config_dir, state)
     VALUES ($1, 'claude-max-1', 'claude-oauth', '/tmp/claude-max-1', 'active'),
            ($1, 'claude-max-2', 'claude-oauth', '/tmp/claude-max-2', 'active')
     ON CONFLICT (user_id, name) DO NOTHING`,
    [USER_ID]
  );
  await useAccount(USER_ID, "claude-max-1");

  // Pin claude-max-1 5h cap small so a tiny event trips 90%.
  await query(
    `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
     VALUES ($1, 'claude-max-1', '5h', 0, 1000, 0, NOW())
     ON CONFLICT (user_id, profile, "window")
     DO UPDATE SET total_tokens=0, cap_tokens=1000, pct=0, updated_at=NOW()`,
    [USER_ID]
  );
  // claude-max-1 24h/7d: healthy, huge cap
  for (const w of ["24h", "7d"]) {
    await query(
      `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
       VALUES ($1, 'claude-max-1', $2, 0, 1000000, 0, NOW())
       ON CONFLICT (user_id, profile, "window")
       DO UPDATE SET total_tokens=0, cap_tokens=1000000, pct=0, updated_at=NOW()`,
      [USER_ID, w]
    );
  }
  // claude-max-2: fully healthy
  for (const w of ["5h", "24h", "7d"]) {
    await query(
      `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
       VALUES ($1, 'claude-max-2', $2, 0, 1000000, 0, NOW())
       ON CONFLICT (user_id, profile, "window")
       DO UPDATE SET total_tokens=0, cap_tokens=1000000, pct=0, updated_at=NOW()`,
      [USER_ID, w]
    );
  }
  await query(
    `DELETE FROM usage_events WHERE user_id = $1 AND profile = 'claude-max-1'`,
    [USER_ID]
  );
});

after(async () => {
  if (!isAvailable()) return;
  if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);
  await query(
    `DELETE FROM usage_events WHERE user_id = $1 AND profile IN ('claude-max-1','claude-max-2')`,
    [USER_ID]
  );
  await query(
    `DELETE FROM usage_windows WHERE user_id = $1 AND profile IN ('claude-max-1','claude-max-2')`,
    [USER_ID]
  );
  await query(`DELETE FROM active_account WHERE user_id = $1`, [USER_ID]);
  await query(`DELETE FROM accounts WHERE user_id = $1`, [USER_ID]);
  await query(`DELETE FROM users WHERE id = $1`, [USER_ID]);
  await closePool();
});

test(
  "e2e: fake JSONL -> tail -> tally -> router -> handoff",
  { skip: !isAvailable() },
  async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-e2e-"));
    const f = path.join(tmp, "session.jsonl");
    fs.writeFileSync(f, "");

    const handle = await startWatcher(f, async (ev) => {
      await persistEvent(USER_ID, "claude-max-1", ev);
    });

    // Append ~950 tokens (>= 90% of 1000-token cap).
    fs.appendFileSync(
      f,
      JSON.stringify({
        type: "assistant",
        message: {
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 950,
          },
        },
        requestId: "req_e2e_1",
        timestamp: new Date().toISOString(),
        sessionId: "sess-E2E",
        cwd: tmp,
      }) + "\n"
    );

    // Let the watcher and persist run.
    await new Promise((r) => setTimeout(r, 500));
    await stopWatcher(handle);
    await recomputeWindows(USER_ID, "claude-max-1");

    const decision = await evaluateAndAct(USER_ID, {
      priorSessionId: "sess-E2E",
      cwd: tmp,
    });

    assert.equal(decision.action, "handoff");
    assert.equal(decision.target, "claude-max-2");
    assert.ok(fs.existsSync(PENDING_FILE), "handoff-pending breadcrumb written");

    const pending = JSON.parse(fs.readFileSync(PENDING_FILE, "utf8"));
    assert.equal(pending.prior_session_id, "sess-E2E");
    assert.equal(pending.cwd, tmp);
  }
);

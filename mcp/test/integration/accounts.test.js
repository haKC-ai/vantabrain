import { test, after } from "node:test";
import assert from "node:assert/strict";
import { isAvailable, closePool } from "../../db.js";
import {
  listAccounts, getActiveAccount, useAccount, accountStatus,
} from "../../modules/accounts.js";

const USER_ID = "00000000-0000-0000-0000-000000000001";

after(async () => { if (isAvailable()) await closePool(); });

test("listAccounts returns the seeded accounts", { skip: !isAvailable() }, async () => {
  const accounts = await listAccounts(USER_ID);
  const names = accounts.map(a => a.name).sort();
  assert.deepEqual(names, ["claude-max-1", "claude-max-2", "gemini"]);
});

test("getActiveAccount returns claude-max-1 by default", { skip: !isAvailable() }, async () => {
  const active = await getActiveAccount(USER_ID);
  assert.equal(active.name, "claude-max-1");
});

test("useAccount swaps the active account and writes the env file", { skip: !isAvailable() }, async () => {
  const result = await useAccount(USER_ID, "claude-max-2");
  assert.equal(result.account.name, "claude-max-2");
  assert.match(result.envLine, /^export CLAUDE_CONFIG_DIR=/);
  // restore for following tests
  await useAccount(USER_ID, "claude-max-1");
});

test("useAccount rejects unknown account", { skip: !isAvailable() }, async () => {
  await assert.rejects(() => useAccount(USER_ID, "nonexistent"), /unknown account/);
});

test("accountStatus returns active + recent swaps", { skip: !isAvailable() }, async () => {
  const s = await accountStatus(USER_ID);
  assert.ok(s.active);
  assert.ok(Array.isArray(s.recent));
});

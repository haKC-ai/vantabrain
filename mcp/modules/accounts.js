/**
 * accounts.js — Claude profile and provider registry.
 *
 * Manages the set of accounts (claude-max-1, claude-max-2, gemini),
 * tracks which one is active, and writes ~/VantaBrain/.active-account
 * containing an `export CLAUDE_CONFIG_DIR=…` line for spawned shells.
 *
 * Credentials are NOT stored here. Provider keys live in ~/VantaBrain/.env
 * (mode 600, gitignored). Claude OAuth tokens live inside each profile's
 * ~/.claude{,-max-2}/ directory as Claude Code manages them.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isAvailable, query } from "../db.js";

const ACTIVE_FILE = path.join(os.homedir(), "VantaBrain", ".active-account");

/** All accounts for a user, with state. */
export async function listAccounts(userId) {
  if (!isAvailable()) return [];
  const r = await query(
    `SELECT name, kind, config_dir, state, last_used_at
       FROM accounts WHERE user_id = $1 ORDER BY name`,
    [userId]
  );
  return r.rows;
}

/** Returns the row joined account+active_account for the user's current pick. */
export async function getActiveAccount(userId) {
  if (!isAvailable()) return null;
  const r = await query(
    `SELECT a.name, a.kind, a.config_dir, a.state, aa.set_at
       FROM active_account aa
       JOIN accounts a
         ON a.user_id = aa.user_id
        AND a.name    = aa.account_name
      WHERE aa.user_id = $1`,
    [userId]
  );
  return r.rows[0] ?? null;
}

/**
 * Swap the active account. Updates active_account, bumps last_used_at,
 * writes ~/VantaBrain/.active-account with the export line.
 *
 * @returns {{ account: object, envLine: string }}
 */
export async function useAccount(userId, name) {
  if (!isAvailable()) throw new Error("PostgreSQL not configured");

  const r = await query(
    `SELECT name, kind, config_dir, state
       FROM accounts WHERE user_id = $1 AND name = $2`,
    [userId, name]
  );
  if (r.rows.length === 0) throw new Error(`unknown account: ${name}`);
  const account = r.rows[0];

  await query(
    `INSERT INTO active_account (user_id, account_name, set_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET account_name = EXCLUDED.account_name,
           set_at       = NOW()`,
    [userId, name]
  );
  await query(
    `UPDATE accounts SET last_used_at = NOW()
      WHERE user_id = $1 AND name = $2`,
    [userId, name]
  );

  // Build the env line — Claude OAuth profiles use CLAUDE_CONFIG_DIR.
  // Gemini does not need an env swap (the router decides per-task).
  let envLine = "";
  if (account.kind === "claude-oauth" && account.config_dir) {
    // Reject control chars and characters that would break POSIX single-quoting
    // or enable command substitution. If future tooling writes a malicious
    // config_dir into the DB, it can't hijack the hook that sources this file.
    if (/[\x00-\x1f]/.test(account.config_dir)) {
      throw new Error("invalid config_dir: contains control characters");
    }
    // POSIX-safe single-quote: wrap in '...' and escape embedded single quotes
    // as '\'' . This is the same trick shell-escape libraries use.
    const quoted = `'${account.config_dir.replace(/'/g, `'\\''`)}'`;
    envLine = `export CLAUDE_CONFIG_DIR=${quoted}\n`;
  } else {
    envLine = `# active account: ${name} (${account.kind})\n`;
  }

  fs.mkdirSync(path.dirname(ACTIVE_FILE), { recursive: true });
  // O_NOFOLLOW blocks symlink-target write attacks — if an attacker
  // pre-creates .active-account as a symlink, this throws ELOOP instead
  // of silently writing to the symlink target.
  const fd = fs.openSync(
    ACTIVE_FILE,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
    0o600
  );
  try {
    fs.writeSync(fd, envLine);
  } finally {
    fs.closeSync(fd);
  }

  return { account, envLine: envLine.trim() };
}

/** Active account + recent swaps from session_logs. */
export async function accountStatus(userId) {
  const active = await getActiveAccount(userId);
  if (!isAvailable()) return { active, recent: [] };
  const recent = await query(
    `SELECT account_name, set_at
       FROM active_account
      WHERE user_id = $1
   ORDER BY set_at DESC LIMIT 5`,
    [userId]
  );
  return { active, recent: recent.rows };
}

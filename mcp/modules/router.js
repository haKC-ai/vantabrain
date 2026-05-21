/**
 * router.js — VantaBrain router. Pure decision logic + side-effect helpers.
 *
 * The decision function (`decide`) is pure and unit-tested. The side-effect
 * helpers (`handoff`, `recommendGemini`, `setPolicy`) wrap accounts.js,
 * usage.js, and the session_log path. Auto-trigger wiring lives at the
 * bottom of this file.
 */

const WINDOWS = ["5h", "24h", "7d"];

/**
 * Decide what to do given the current router state.
 * Pure function — no I/O.
 *
 * @param {{
 *   activeName: string,
 *   accounts: Record<string, { kind: string, windows: object, state?: string }>,
 *   policy: 'code' | 'plan' | 'review',
 *   threshold: number
 * }} state
 * @returns {{ action: 'continue'|'handoff'|'recommend-gemini', target?: string, reason?: string }}
 */
export function decide(state) {
  const { activeName, accounts, policy, threshold } = state;
  const active = accounts[activeName];

  // Plan/review policies always recommend gemini regardless of usage.
  if (policy === "plan" || policy === "review") {
    return { action: "recommend-gemini", reason: `policy=${policy}` };
  }

  if (!active || active.kind !== "claude-oauth") {
    return { action: "continue" };
  }

  // Find the highest-pressure window on the active account.
  const hot = WINDOWS.find(w => Number(active.windows?.[w] ?? 0) >= threshold);
  if (!hot) return { action: "continue" };

  // Active is over threshold → look for another healthy claude account.
  const others = Object.entries(accounts)
    .filter(([n, a]) =>
      n !== activeName &&
      a.kind === "claude-oauth" &&
      a.state !== "capped" &&
      a.state !== "disabled" &&
      WINDOWS.every(w => Number(a.windows?.[w] ?? 0) < threshold)
    )
    .map(([n]) => n);

  if (others.length > 0) {
    return {
      action: "handoff",
      target: others[0],
      reason: `${activeName} ${hot} ≥ ${threshold}%`,
    };
  }

  // No healthy claude account → recommend gemini fallback.
  // (Whether a gemini account is actually configured is handled by the
  // side-effect helper; `decide` just reports the recommendation.)
  if (!accounts["gemini"] || accounts["gemini"].state !== "disabled") {
    return {
      action: "recommend-gemini",
      reason: `all claude accounts ≥ ${threshold}%`,
    };
  }

  return { action: "continue", reason: "no fallback available" };
}

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isAvailable, query } from "../db.js";
import { listAccounts, getActiveAccount, useAccount } from "./accounts.js";
import { getWindows } from "./usage.js";

const PENDING_FILE = path.join(os.homedir(), "VantaBrain", ".handoff-pending");
const POLICY_FILE  = path.join(os.homedir(), "VantaBrain", ".router-policy");
const DEFAULT_POLICY = "code";
const DEFAULT_THRESHOLD = 90;

/**
 * Write a file at a fixed path with mode 0600 and O_NOFOLLOW so an attacker
 * who pre-creates the path as a symlink cannot redirect the write to another
 * file. Used for every file under ~/VantaBrain/.
 */
function writeSecure(target, content) {
  const fd = fs.openSync(
    target,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
    0o600
  );
  try {
    fs.writeSync(fd, content);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Snapshot the router's input state from Neon and the policy file.
 * @param {string} userId
 * @returns {Promise<object>} state for decide()
 */
export async function loadState(userId) {
  if (!isAvailable()) {
    return { activeName: null, accounts: {}, policy: DEFAULT_POLICY, threshold: DEFAULT_THRESHOLD };
  }
  const active = await getActiveAccount(userId);
  const all = await listAccounts(userId);
  const accounts = {};
  for (const a of all) {
    const windows = await getWindows(userId, a.name);
    const winMap = {};
    for (const w of ["5h", "24h", "7d"]) {
      winMap[w] = windows[w]?.pct ?? 0;
    }
    accounts[a.name] = {
      kind:    a.kind,
      state:   a.state,
      windows: winMap,
    };
  }
  let policy = DEFAULT_POLICY;
  if (fs.existsSync(POLICY_FILE)) {
    const v = fs.readFileSync(POLICY_FILE, "utf8").trim();
    if (["code", "plan", "review"].includes(v)) policy = v;
  }
  return {
    activeName: active?.name ?? null,
    accounts,
    policy,
    threshold: DEFAULT_THRESHOLD,
  };
}

/**
 * Execute a hard handoff. Writes ~/VantaBrain/.handoff-pending, swaps the
 * active account, returns a result the caller can surface.
 *
 * The caller is responsible for spawning the new Claude Code window — this
 * function only writes the breadcrumb and updates DB state.
 *
 * @param {string} userId
 * @param {{ target: string, reason: string, priorSessionId: string, cwd: string }} opts
 */
export async function handoff(userId, { target, reason, priorSessionId, cwd }) {
  // 1. Write the breadcrumb FIRST. If the swap fails after, the next session
  //    can still recover.
  const pending = {
    prior_session_id: priorSessionId,
    cwd,
    reason,
    ts: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(PENDING_FILE), { recursive: true });
  writeSecure(PENDING_FILE, JSON.stringify(pending));

  // 2. Swap the active account.
  const swap = await useAccount(userId, target);

  return { target, reason, envLine: swap.envLine, pendingFile: PENDING_FILE };
}

/**
 * Set the router policy. Writes ~/VantaBrain/.router-policy.
 * @param {'code'|'plan'|'review'} policy
 */
export function setPolicy(policy) {
  if (!["code", "plan", "review"].includes(policy)) {
    throw new Error(`invalid policy: ${policy}`);
  }
  fs.mkdirSync(path.dirname(POLICY_FILE), { recursive: true });
  writeSecure(POLICY_FILE, policy);
  return { policy };
}

export { PENDING_FILE, POLICY_FILE, DEFAULT_THRESHOLD };

/**
 * Load state, decide, and (if action is handoff) execute it. Idempotent and
 * serialized — concurrent callers queue behind each other via an in-process
 * promise mutex, so two simultaneous triggers can't double-swap accounts or
 * write a torn .handoff-pending.
 *
 * @param {string} userId
 * @param {{ priorSessionId: string, cwd: string }} ctx
 * @returns {Promise<{ action: string, target?: string, reason?: string }>}
 */
let _evalLock = Promise.resolve();
export function evaluateAndAct(userId, { priorSessionId, cwd }) {
  const run = _evalLock.then(async () => {
    const state = await loadState(userId);
    const decision = decide(state);

    if (decision.action === "handoff" && decision.target && decision.target !== state.activeName) {
      await handoff(userId, {
        target: decision.target,
        reason: decision.reason,
        priorSessionId,
        cwd,
      });
    }
    return decision;
  });
  // Swallow errors on the lock chain so one failure doesn't block subsequent
  // calls, but still propagate the error to the current caller via `run`.
  _evalLock = run.catch(() => {});
  return run;
}

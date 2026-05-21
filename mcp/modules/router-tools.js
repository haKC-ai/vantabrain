/**
 * router-tools.js — Thin wrappers around usage / accounts / router exposed
 * as MCP tools. Returns plain strings (or JSON-stringified objects) the MCP
 * server wraps in a text content block.
 */
import { getWindows } from "./usage.js";
import { listAccounts, useAccount, accountStatus } from "./accounts.js";
import { loadState, handoff, setPolicy, evaluateAndAct } from "./router.js";

const USER_ID = "00000000-0000-0000-0000-000000000001";

function fmtTable(rows, cols) {
  if (!rows || rows.length === 0) return "(no rows)";
  const header = cols.join(" | ");
  const sep = cols.map(c => "-".repeat(c.length)).join("-+-");
  const body = rows.map(r => cols.map(c => String(r[c] ?? "")).join(" | "));
  return [header, sep, ...body].join("\n");
}

export async function tool_usage_status() {
  const accounts = await listAccounts(USER_ID);
  const out = [];
  for (const a of accounts) {
    if (a.kind !== "claude-oauth") continue;
    const w = await getWindows(USER_ID, a.name);
    for (const win of ["5h", "24h", "7d"]) {
      out.push({
        profile: a.name,
        window:  win,
        pct:     w[win]?.pct ?? 0,
        total:   w[win]?.total ?? 0,
        cap:     w[win]?.cap ?? 0,
      });
    }
  }
  return fmtTable(out, ["profile", "window", "pct", "total", "cap"]);
}

export async function tool_account_list() {
  const a = await listAccounts(USER_ID);
  return fmtTable(a, ["name", "kind", "state", "config_dir", "last_used_at"]);
}

export async function tool_account_use({ name }) {
  const r = await useAccount(USER_ID, name);
  return `active account → ${r.account.name}\n${r.envLine}`;
}

export async function tool_account_status() {
  const s = await accountStatus(USER_ID);
  const recent = (s.recent || []).map(r => `  ${r.set_at}  ${r.account_name}`).join("\n");
  return `active: ${s.active?.name ?? "(none)"}\nrecent:\n${recent}`;
}

export async function tool_route_status() {
  const s = await loadState(USER_ID);
  const lines = [
    `policy:    ${s.policy}`,
    `threshold: ${s.threshold}%`,
    `active:    ${s.activeName}`,
    "",
    "accounts:",
  ];
  for (const [name, a] of Object.entries(s.accounts)) {
    lines.push(`  ${name} (${a.kind}, ${a.state}) ` +
      Object.entries(a.windows).map(([w, p]) => `${w}=${p}%`).join(" "));
  }
  return lines.join("\n");
}

export async function tool_route_set_policy({ policy }) {
  const r = setPolicy(policy);
  return `router policy → ${r.policy}`;
}

export async function tool_route_handoff({ reason, priorSessionId, cwd }) {
  const state = await loadState(USER_ID);
  // Pick the other claude account explicitly.
  const target = Object.entries(state.accounts)
    .find(([n, a]) =>
      n !== state.activeName &&
      a.kind === "claude-oauth" &&
      a.state !== "capped" &&
      a.state !== "disabled"
    )?.[0];
  if (!target) return "no available claude-oauth account to hand off to";
  const r = await handoff(USER_ID, {
    target,
    reason: reason || "manual",
    priorSessionId: priorSessionId || "unknown",
    cwd: cwd || process.cwd(),
  });
  return `handoff queued → ${r.target} (reason: ${reason || "manual"})`;
}

export async function tool_route_evaluate({ priorSessionId, cwd } = {}) {
  const decision = await evaluateAndAct(USER_ID, {
    priorSessionId: priorSessionId || "unknown",
    cwd: cwd || process.cwd(),
  });
  return JSON.stringify(decision, null, 2);
}

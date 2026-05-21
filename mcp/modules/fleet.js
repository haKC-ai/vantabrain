/**
 * Fleet status — reads inventory.json (populated by brain-fleet scan).
 * Read-only from MCP. No SSH from the server.
 * When PG is available, reads from fleet_hosts/fleet_projects scoped by user_id.
 */
import fs from "node:fs";
import path from "node:path";
import { getVault, getUserId } from "./vault.js";
import { logActivity } from "./activity.js";

export async function tool_fleet_status() {
  // ── Try PG first (multi-tenant) ──────────────────────────────────────────
  try {
    const { isAvailable, query: pgQuery } = await import('../db.js');
    if (isAvailable()) {
      const userId = await getUserId();
      if (userId !== 'local') {
        const hostsRes = await pgQuery(
          `SELECT host_alias, hostname, reachable, claude_version, has_claude_md, has_brain_mcp
           FROM fleet_hosts WHERE user_id = $1 ORDER BY host_alias`,
          [userId]
        );
        const projRes = await pgQuery(
          `SELECT name, path, is_local, has_claude_md, claude_md_current
           FROM fleet_projects WHERE user_id = $1 ORDER BY name`,
          [userId]
        );

        const hosts = hostsRes.rows;
        const projects = projRes.rows;
        const localProjects = projects.filter(p => p.is_local);
        const remoteHosts = hosts;

        const localEnrolled = localProjects.filter(p => p.has_claude_md).length;
        const localStale = localProjects.filter(p => p.has_claude_md && !p.claude_md_current).length;
        const remoteReachable = remoteHosts.filter(h => h.reachable).length;
        const remoteEnrolled = remoteHosts.filter(h => h.reachable && h.has_claude_md && h.has_brain_mcp).length;

        const lines = [
          `VantaBrain Fleet Status (from PG)`,
          `${"═".repeat(50)}`,
          `Local:  ${localProjects.length} projects  |  ${localEnrolled} enrolled  |  ${localStale} stale`,
          `Remote: ${remoteHosts.length} hosts     |  ${remoteReachable} reachable  |  ${remoteEnrolled} enrolled`,
        ];

        logActivity("search", "fleet_status", `${localProjects.length} local, ${remoteHosts.length} remote (PG)`);
        return lines.join("\n");
      }
    }
  } catch {
    // PG not available — fall through to inventory.json
  }

  // ── Fallback: inventory.json ─────────────────────────────────────────────
  const VAULT = getVault();
  const inventoryPath = path.join(VAULT, "fleet", "inventory.json");
  if (!fs.existsSync(inventoryPath)) {
    return "VantaBrain: No fleet inventory found.\nRun `brain-fleet scan --all` in terminal to discover Claude Code installs.";
  }

  let inv;
  try {
    inv = JSON.parse(fs.readFileSync(inventoryPath, "utf-8"));
  } catch (err) {
    process.stderr.write(`[fleet] inventory parse error: ${err.message}\n`);
    return `VantaBrain: fleet inventory is corrupt. Re-run brain-fleet scan.`;
  }

  const local = inv.local || [];
  const remote = inv.remote || [];

  const localEnrolled = local.filter((i) => i.has_claude_md).length;
  const localStale = local.filter((i) => i.has_claude_md && !i.claude_md_current).length;
  const localNeeds = local.length - localEnrolled;

  const remoteReachable = remote.filter((i) => i.reachable).length;
  const remoteEnrolled = remote.filter((i) => i.reachable && i.has_claude_md && i.has_brain_mcp).length;
  const remoteClaude = remote.filter((i) => i.reachable && i.claude_bin && i.claude_bin !== "none").length;

  const lines = [
    `VantaBrain Fleet Status`,
    `${"═".repeat(50)}`,
    `Last scan: ${inv.last_scan || "never"}  Machine: ${inv.machine || "unknown"}`,
    ``,
    `Local:  ${local.length} projects  |  ${localEnrolled} enrolled  |  ${localStale} stale  |  ${localNeeds} unenrolled`,
    `Remote: ${remote.length} hosts     |  ${remoteReachable} reachable  |  ${remoteEnrolled} enrolled  |  ${remoteClaude} have claude`,
  ];

  if (localStale > 0) lines.push(`\n[!] ${localStale} project(s) have stale CLAUDE.md — run: brain-fleet enroll all --yes`);
  if (localNeeds > 0) lines.push(`[!] ${localNeeds} project(s) need enrollment — run: brain-fleet enroll all`);
  if (remoteClaude > remoteEnrolled) lines.push(`[!] ${remoteClaude - remoteEnrolled} remote(s) have Claude but not enrolled`);

  // list unenrolled locals
  const needsList = local.filter((i) => !i.has_claude_md);
  if (needsList.length > 0) {
    lines.push(`\nUnenrolled projects:`);
    for (const item of needsList) {
      lines.push(`  ! ${item.name} (${item.path})`);
    }
  }

  // list remotes with claude
  const remoteWithClaude = remote.filter((i) => i.reachable && i.claude_bin && i.claude_bin !== "none");
  if (remoteWithClaude.length > 0) {
    lines.push(`\nRemote Claude installs:`);
    for (const item of remoteWithClaude) {
      const enrolled = item.has_claude_md && item.has_brain_mcp;
      const icon = enrolled ? "[ok]" : "!";
      lines.push(`  ${icon} ${item.host} — claude ${item.claude_version}  brain_mcp=${item.has_brain_mcp}  projects=${(item.projects || []).length}`);
    }
  }

  logActivity("search", "fleet_status", `${local.length} local, ${remote.length} remote`);

  return lines.join("\n");
}

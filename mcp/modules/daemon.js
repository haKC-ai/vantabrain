/**
 * Parallel-session daemon — MCP tools for daemon coordination.
 *
 * Provides tools for Claude sessions to interact with the daemon protocol
 * without needing raw shell access. Workers can claim/seal/release slices,
 * and any session can check daemon status.
 *
 * Channel format: <epoch>  <worker-id>  <VERB>  <payload>
 * Verbs: CLAIM, SEAL, RELEASE, NOTE, ASK
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { getVault } from "./vault.js";
import { logActivity } from "./activity.js";
import { getSessionId } from "./live.js";

// ── helpers ─────────────────────────────────────────────────────────────────

function daemonPaths() {
  const VAULT = getVault();
  return {
    STATE_DIR: path.join(VAULT, ".daemon"),
    STATE_FILE: path.join(VAULT, ".daemon", "state.json"),
    PID_FILE: path.join(VAULT, ".daemon", "daemon.pid"),
    LAST_TIP: path.join(VAULT, ".daemon", "last-tip"),
  };
}

function readDaemonState() {
  const { STATE_FILE } = daemonPaths();
  if (!fs.existsSync(STATE_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
  } catch {
    return null;
  }
}

function channelLog() {
  const state = readDaemonState();
  return state?.channel_log || "/tmp/brain-daemon.log";
}

function workerId() {
  // Use session UUID prefix as worker ID for MCP sessions
  return `mcp-${getSessionId().slice(0, 8)}`;
}

function channelAppend(verb, payload) {
  const log = channelLog();
  const epoch = Math.floor(Date.now() / 1000);
  const line = `${epoch}  ${workerId()}  ${verb}  ${payload}\n`;
  try {
    fs.appendFileSync(log, line, "utf-8");
    return true;
  } catch (err) {
    process.stderr.write(`[daemon] channel append failed: ${err.message}\n`);
    return false;
  }
}

function isDaemonRunning() {
  const { PID_FILE } = daemonPaths();
  if (!fs.existsSync(PID_FILE)) return false;
  try {
    const pid = fs.readFileSync(PID_FILE, "utf-8").trim();
    // Check if process is alive
    process.kill(parseInt(pid, 10), 0);
    return true;
  } catch {
    return false;
  }
}

// ── tools ───────────────────────────────────────────────────────────────────

/**
 * Show daemon status: running state, project, claims, commit count.
 */
export function tool_daemon_status() {
  const state = readDaemonState();
  const running = isDaemonRunning();

  if (!state) {
    logActivity("daemon", "daemon_status", "no state");
    return [
      "Parallel-session daemon: NOT CONFIGURED",
      "",
      "Start with: brain-daemon start <project-dir> [--runtime <path>]",
      "Or use daemon_start via MCP.",
    ].join("\n");
  }

  const claims = state.claims || {};
  const claimCount = Object.keys(claims).length;

  const lines = [
    "Parallel-session daemon",
    "=".repeat(40),
    `Status:      ${running ? "RUNNING" : "STOPPED"}`,
    `Project:     ${state.project_dir || "?"}`,
    `Runtime:     ${state.runtime_dir || "-"}`,
    `Channel:     ${state.channel_log || "?"}`,
    `Commits:     ${state.commits || 0}`,
    `Last commit: ${state.last_commit || "none"}`,
    `Claims:      ${claimCount} active`,
  ];

  if (claimCount > 0) {
    lines.push("");
    for (const [w, c] of Object.entries(claims)) {
      lines.push(`  ${w}: slice=${c.slice || "?"} paths=${c.paths || "?"}`);
    }
  }

  lines.push("");
  lines.push(`This session: ${workerId()}`);

  // Show recent channel lines
  const log = channelLog();
  if (fs.existsSync(log)) {
    try {
      const content = fs.readFileSync(log, "utf-8");
      const logLines = content.split("\n").filter(l => l && !l.startsWith("#")).slice(-10);
      if (logLines.length > 0) {
        lines.push("", "Recent channel activity:");
        for (const l of logLines) {
          lines.push(`  ${l}`);
        }
      }
    } catch {
      // ignore read errors
    }
  }

  logActivity("daemon", "daemon_status", running ? "running" : "stopped");
  return lines.join("\n");
}

/**
 * Start the daemon for a project directory.
 */
export function tool_daemon_start({ project_dir, runtime_dir, channel_log }) {
  if (!project_dir) return "project_dir required";

  const VAULT = getVault();
  const script = path.join(VAULT, "bin", "brain-daemon");
  if (!fs.existsSync(script)) {
    return "brain-daemon script not found. Check VantaBrain installation.";
  }

  if (isDaemonRunning()) {
    return "Daemon already running. Stop it first with daemon_stop.";
  }

  // Build shell command with properly escaped args
  const parts = [script, "start", project_dir];
  if (runtime_dir) { parts.push("--runtime"); parts.push(runtime_dir); }
  if (channel_log) { parts.push("--log"); parts.push(channel_log); }
  const escaped = parts.map(a => `"${a.replace(/"/g, '\\"')}"`).join(" ");

  try {
    execFileSync("bash", ["-c", `nohup ${escaped} >/dev/null 2>&1 &`], {
      cwd: VAULT,
      timeout: 5000,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    // Wait briefly for state file to appear
    const { STATE_FILE } = daemonPaths();
    let attempts = 0;
    while (!fs.existsSync(STATE_FILE) && attempts < 10) {
      execFileSync("sleep", ["0.2"]);
      attempts++;
    }

    logActivity("daemon", "daemon_start", project_dir);
    return `Daemon starting for ${project_dir}. Run daemon_status to verify.`;
  } catch (err) {
    return `Failed to start daemon: ${err.message}`;
  }
}

/**
 * Stop the running daemon.
 */
export function tool_daemon_stop() {
  const VAULT = getVault();
  const script = path.join(VAULT, "bin", "brain-daemon");
  if (!fs.existsSync(script)) return "brain-daemon script not found.";

  try {
    const result = execFileSync(script, ["stop"], {
      cwd: VAULT,
      timeout: 5000,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    logActivity("daemon", "daemon_stop", "stopped");
    return result || "daemon stopped";
  } catch (err) {
    return `Stop failed: ${err.stderr?.trim() || err.message}`;
  }
}

/**
 * Claim a slice before editing. Reserves paths so the daemon can track
 * ownership and warn on overlaps.
 */
export function tool_daemon_claim({ slice, paths }) {
  if (!slice) return "slice name required";
  const pathStr = paths || "-";

  if (!isDaemonRunning()) {
    return "Daemon not running. Start it first with daemon_start or brain-daemon start.";
  }

  const ok = channelAppend("CLAIM", `${slice} ${pathStr}`);
  if (!ok) return "Failed to write to channel log";

  logActivity("daemon", "daemon_claim", `${slice} ${pathStr}`);
  return `Claimed slice '${slice}' (paths: ${pathStr}). Worker: ${workerId()}`;
}

/**
 * Seal a slice — signals the daemon to commit, push, and deploy.
 * Ensure all files are saved before calling this.
 */
export function tool_daemon_seal({ slice, paths }) {
  if (!slice) return "slice name required";
  const pathStr = paths || "-";

  if (!isDaemonRunning()) {
    return "Daemon not running. Start it first with daemon_start or brain-daemon start.";
  }

  const ok = channelAppend("SEAL", `${slice} ${pathStr}`);
  if (!ok) return "Failed to write to channel log";

  logActivity("daemon", "daemon_seal", `${slice} ${pathStr}`);
  return `Sealed slice '${slice}' (paths: ${pathStr}). Daemon will commit + push + deploy. Worker: ${workerId()}`;
}

/**
 * Release a claimed slice without sealing (abandon).
 */
export function tool_daemon_release({ slice }) {
  if (!slice) return "slice name required";

  const ok = channelAppend("RELEASE", slice);
  if (!ok) return "Failed to write to channel log";

  logActivity("daemon", "daemon_release", slice);
  return `Released slice '${slice}'. Worker: ${workerId()}`;
}

/**
 * Post a note to the daemon channel (informational).
 */
export function tool_daemon_note({ text }) {
  if (!text) return "text required";

  const ok = channelAppend("NOTE", text);
  if (!ok) return "Failed to write to channel log";

  logActivity("daemon", "daemon_note", text.slice(0, 80));
  return `Note posted to channel. Worker: ${workerId()}`;
}

/**
 * Post a blocking question to the daemon channel.
 */
export function tool_daemon_ask({ question }) {
  if (!question) return "question required";

  const ok = channelAppend("ASK", question);
  if (!ok) return "Failed to write to channel log";

  logActivity("daemon", "daemon_ask", question.slice(0, 80));
  return `Question posted to channel — daemon will flag for human decision. Worker: ${workerId()}`;
}

/**
 * Read recent channel log lines.
 */
export function tool_daemon_log({ n }) {
  const count = n || 30;
  const log = channelLog();

  if (!fs.existsSync(log)) {
    return "No channel log found. Daemon may not have been started yet.";
  }

  try {
    const content = fs.readFileSync(log, "utf-8");
    const lines = content.split("\n").slice(-count);
    logActivity("daemon", "daemon_log", `${count} lines`);
    return lines.join("\n") || "(empty)";
  } catch (err) {
    return `Failed to read channel log: ${err.message}`;
  }
}

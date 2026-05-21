/**
 * Live mode + session tracking — daemon control, session registry.
 * Uses execFileSync with argument arrays for brain-live calls.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { getVault } from "./vault.js";
import { logActivity } from "./activity.js";

const CURRENT_SESSION_ID = crypto.randomUUID();
let currentProject = null;
let sessionRegistered = false;

export function getSessionId() {
  return CURRENT_SESSION_ID;
}

function liveDirs() {
  const VAULT = getVault();
  return {
    LIVE_DIR: path.join(VAULT, ".live"),
    SESSION_REGISTRY: path.join(VAULT, ".live", "sessions.json"),
    LIVE_STATE: path.join(VAULT, ".live", "state.json"),
  };
}

function ensureLiveDir() {
  const { LIVE_DIR } = liveDirs();
  if (!fs.existsSync(LIVE_DIR)) fs.mkdirSync(LIVE_DIR, { recursive: true });
}

/**
 * Execute brain-live safely — no shell interpolation.
 */
function brainLiveExec(args) {
  const VAULT = getVault();
  const script = path.join(VAULT, "bin", "brain-live");
  if (!fs.existsSync(script)) return null;
  try {
    return execFileSync(script, args, {
      cwd: VAULT,
      timeout: 5000,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    process.stderr.write(`[live] brain-live exec error: ${err.message}\n`);
    return null;
  }
}

function registerSession(project) {
  currentProject = project || currentProject;
  brainLiveExec(["register", CURRENT_SESSION_ID, currentProject || ""]);
}

function closeSession() {
  brainLiveExec(["close", CURRENT_SESSION_ID]);
}

export function ensureSessionRegistered(toolName, args) {
  if (!sessionRegistered) {
    registerSession(args?.project || null);
    sessionRegistered = true;
  } else {
    registerSession(args?.project || currentProject);
  }
}

// close session on exit
process.on("exit", () => closeSession());
process.on("SIGTERM", () => { closeSession(); process.exit(0); });
process.on("SIGINT", () => { closeSession(); process.exit(0); });

export function tool_live_status() {
  ensureLiveDir();
  const { LIVE_STATE, SESSION_REGISTRY } = liveDirs();

  let state = { running: false };
  if (fs.existsSync(LIVE_STATE)) {
    try {
      state = JSON.parse(fs.readFileSync(LIVE_STATE, "utf-8"));
    } catch (err) {
      process.stderr.write(`[live] state parse error: ${err.message}\n`);
    }
  }

  let sessions = [];
  if (fs.existsSync(SESSION_REGISTRY)) {
    try {
      sessions = JSON.parse(fs.readFileSync(SESSION_REGISTRY, "utf-8"));
    } catch (err) {
      process.stderr.write(`[live] session registry parse error: ${err.message}\n`);
    }
  }

  const active = sessions.filter((s) => s.status === "active");
  const stale = sessions.filter((s) => s.status === "stale");
  const completed = sessions.filter((s) => s.status === "completed");

  const lines = [
    `VantaBrain Live Mode`,
    `${"=".repeat(40)}`,
    `Daemon:       ${state.running ? "RUNNING (pid " + state.pid + ")" : "STOPPED"}`,
    `Interval:     ${state.interval || "?"}s`,
    `Last sync:    ${state.last_sync || "never"}`,
    `Sync count:   ${state.sync_count || 0}`,
    `Last patrol:  ${state.last_patrol || "never"}`,
    ``,
    `This session: ${CURRENT_SESSION_ID} (project: ${currentProject || "none"})`,
    ``,
    `Sessions: ${active.length} active, ${stale.length} stale, ${completed.length} completed`,
  ];

  if (active.length > 0) {
    lines.push(``);
    lines.push(`Active sessions:`);
    for (const s of active) {
      const isCurrent = s.id === CURRENT_SESSION_ID ? " (this)" : "";
      lines.push(`  > ${s.id.slice(0, 8)} - ${s.project || "?"} on ${s.machine || "?"}${isCurrent}`);
    }
  }

  if (!state.running) {
    lines.push(``);
    lines.push(`Start live mode: brain-live start`);
    lines.push(`Or with custom interval: brain-live start --interval 15`);
  }

  logActivity("live", "live_status", state.running ? "running" : "stopped");
  return lines.join("\n");
}

export function tool_live_toggle({ action }) {
  const act = (action || "").toLowerCase();
  if (act !== "start" && act !== "stop") {
    return "Usage: action must be 'start' or 'stop'";
  }
  const result = brainLiveExec([act]);
  if (result === null) {
    const VAULT = getVault();
    return `brain-live script not found at ${path.join(VAULT, "bin", "brain-live")}. Run onboard.sh to install.`;
  }
  logActivity("live", "live_toggle", act);
  return result || `brain-live ${act} executed`;
}

export function tool_session_list() {
  ensureLiveDir();
  const { SESSION_REGISTRY } = liveDirs();
  const VAULT = getVault();

  let sessions = [];
  if (fs.existsSync(SESSION_REGISTRY)) {
    try {
      sessions = JSON.parse(fs.readFileSync(SESSION_REGISTRY, "utf-8"));
    } catch (err) {
      process.stderr.write(`[live] session registry parse error: ${err.message}\n`);
    }
  }

  const active = sessions.filter((s) => s.status === "active");
  const completed = sessions.filter((s) => s.status === "completed").slice(-10);

  const lines = [`VantaBrain Sessions (this: ${CURRENT_SESSION_ID.slice(0, 8)})`, ""];

  if (active.length > 0) {
    lines.push("Active:");
    for (const s of active) {
      const me = s.id === CURRENT_SESSION_ID ? " << YOU" : "";
      lines.push(`  ${s.id.slice(0, 8)}  project=${s.project || "?"}  machine=${s.machine || "?"}  since=${s.started || "?"}${me}`);
    }
  }

  if (completed.length > 0) {
    lines.push("", "Recent completed:");
    for (const s of completed) {
      lines.push(`  ${s.id.slice(0, 8)}  project=${s.project || "?"}  ${s.started || "?"} -> ${s.ended || "?"}`);
    }
  }

  const sessDir = path.join(VAULT, "sessions");
  if (fs.existsSync(sessDir)) {
    const logs = fs.readdirSync(sessDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .slice(-5);
    if (logs.length > 0) {
      lines.push("", "Recent session logs:");
      for (const l of logs) {
        lines.push(`  ${l}`);
      }
    }
  }

  logActivity("list", "session_list", `${active.length} active, ${completed.length} recent`);
  return lines.join("\n");
}

export async function tool_session_resume({ session_id }) {
  if (!session_id) return "session_id required (8-char prefix or full ID, or a session log filename)";

  const VAULT = getVault();
  let logFile = null;
  const sessDir = path.join(VAULT, "sessions");

  // ── Try PG first for richer context (Phase 6 CPR) ─────────────────────────
  try {
    const { isAvailable, query: pgQuery } = await import('../db.js');
    const { getUserId } = await import('./vault.js');
    if (isAvailable()) {
      const userId = await getUserId();
      if (userId !== 'local') {
        // Search session_logs by project name or partial match
        const pgRes = await pgQuery(
          `SELECT sl.id, sl.project, sl.summary, sl.learned, sl.used, sl.errors, sl.next_items, sl.logged_at
           FROM session_logs sl
           WHERE sl.user_id = $1
             AND (sl.project ILIKE $2 OR sl.summary ILIKE $2)
           ORDER BY sl.logged_at DESC
           LIMIT 1`,
          [userId, `%${session_id}%`]
        );

        if (pgRes.rows.length > 0) {
          const row = pgRes.rows[0];

          // Load the project note
          let projectContext = "";
          if (row.project) {
            const projNote = await pgQuery(
              `SELECT content FROM notes WHERE user_id = $1 AND rel_path LIKE $2 LIMIT 1`,
              [userId, `projects/${row.project}%`]
            );
            if (projNote.rows.length > 0) {
              projectContext = `\n\n--- Project context: ${row.project} ---\n${projNote.rows[0].content}`;
            }
          }

          // Load learnings created near that session's timestamp (within 1 hour)
          let learningsContext = "";
          const learningsRes = await pgQuery(
            `SELECT rel_path, content FROM notes
             WHERE user_id = $1
               AND rel_path LIKE 'learnings/%'
               AND updated_at BETWEEN $2 - interval '1 hour' AND $2 + interval '1 hour'
             ORDER BY updated_at DESC
             LIMIT 10`,
            [userId, row.logged_at]
          );
          if (learningsRes.rows.length > 0) {
            learningsContext = `\n\n--- Learnings from this session ---\n` +
              learningsRes.rows.map(r => `### ${r.rel_path}\n${r.content.slice(0, 300)}`).join("\n\n");
          }

          // Load open next_items that haven't been completed
          let openNextItems = "";
          if (row.next_items && row.next_items.length > 0) {
            openNextItems = `\n\n--- Open next items ---\n` +
              row.next_items.map(item => `- [ ] ${item}`).join("\n");
          }

          logActivity("resume", "session_resume", `PG: ${row.project} (${row.logged_at})`);
          return [
            `VantaBrain Session Resume (from PG): ${row.project}`,
            `${"=".repeat(50)}`,
            `Logged: ${row.logged_at}`,
            `Summary: ${row.summary}`,
            row.learned.length ? `\nLearned:\n${row.learned.map(l => `- ${l}`).join("\n")}` : "",
            row.used.length ? `\nUsed:\n${row.used.map(u => `- ${u}`).join("\n")}` : "",
            row.errors.length ? `\nErrors:\n${row.errors.map(e => `- ${e}`).join("\n")}` : "",
            openNextItems,
            projectContext,
            learningsContext,
          ].filter(Boolean).join("\n");
        }
        // PG didn't find it — fall through to file-based lookup
      }
    }
  } catch {
    // PG not available — fall through
  }

  // ── File-based fallback ──────────────────────────────────────────────────
  if (session_id.endsWith(".md")) {
    logFile = path.join(sessDir, path.basename(session_id));
  } else {
    if (fs.existsSync(sessDir)) {
      const logs = fs.readdirSync(sessDir).filter((f) => f.endsWith(".md")).sort().reverse();
      const match = logs.find((f) => f.includes(session_id));
      if (match) logFile = path.join(sessDir, match);
    }

    if (!logFile) {
      const { SESSION_REGISTRY } = liveDirs();
      if (fs.existsSync(SESSION_REGISTRY)) {
        try {
          const sessions = JSON.parse(fs.readFileSync(SESSION_REGISTRY, "utf-8"));
          const found = sessions.find((s) => s.id.startsWith(session_id));
          if (found && found.project) {
            if (fs.existsSync(sessDir)) {
              const logs = fs.readdirSync(sessDir).filter((f) => f.includes(found.project)).sort().reverse();
              if (logs[0]) logFile = path.join(sessDir, logs[0]);
            }
          }
        } catch (err) {
          process.stderr.write(`[live] session resume registry error: ${err.message}\n`);
        }
      }
    }
  }

  if (!logFile || !fs.existsSync(logFile)) {
    const available = fs.existsSync(sessDir)
      ? fs.readdirSync(sessDir).filter((f) => f.endsWith(".md")).sort().reverse().slice(0, 10)
      : [];
    return `Session not found: ${session_id}\n\nAvailable session logs:\n${available.map((f) => `  ${f}`).join("\n") || "  (none)"}`;
  }

  const content = fs.readFileSync(logFile, "utf-8");

  let projectContext = "";
  const projMatch = content.match(/project[:\s]+(\S+)/i);
  if (projMatch) {
    const projName = path.basename(projMatch[1]);
    const projFile = path.join(VAULT, "projects", `${projName}.md`);
    if (fs.existsSync(projFile)) {
      projectContext = `\n\n--- Project context: ${projName} ---\n${fs.readFileSync(projFile, "utf-8")}`;
    }
  }

  logActivity("resume", "session_resume", path.basename(logFile));
  return `VantaBrain Session Resume: ${path.basename(logFile)}\n${"=".repeat(50)}\n\n${content}${projectContext}`;
}

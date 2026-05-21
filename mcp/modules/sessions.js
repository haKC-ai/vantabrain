/**
 * Session + vault tool implementations — remember, recall, session_log,
 * link_notes, read_note, list_recent, vault_status.
 *
 * Phase 2 additions:
 * - session_log inserts into session_logs table when PG is available.
 * - Active session heartbeat is upserted into the sessions table.
 * - All .md writes remain unchanged — PG is additive, never a replacement.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { compress } from "../compress.js";
import {
  readNote, readNoteSync, writeNote, allNotes, noteSlug, safePath,
  injectWikilinks, frontmatter, updateFrontmatterTimestamp,
  searchVault, listRecent, todaySessionPath, getVault,
  writeNoteContent, getUserId,
} from "./vault.js";
import { gitExec, gitSync, gitPull } from "./git.js";
import { logActivity, getActivityLog } from "./activity.js";

// ── PG helpers ────────────────────────────────────────────────────────────────

/**
 * Lazily load db.js and cache the module reference.
 * Returns a shim with isAvailable() === false when PG is not configured.
 */
let _db = null;
async function getDb() {
  if (_db !== null) return _db;
  try {
    _db = await import("../db.js");
  } catch (importErr) {
    process.stderr.write(`[sessions] db module not loadable: ${importErr.message}\n`);
    _db = { isAvailable: () => false };
  }
  return _db;
}

/**
 * Upsert the current process session into the sessions table.
 * Silently no-ops when PG is not available.
 *
 * @param {string}      sessionKey
 * @param {string|null} project
 * @param {string}      machine
 */
async function pgUpsertSession(sessionKey, project, machine) {
  const db = await getDb();
  if (!db.isAvailable()) return;
  const userId = await getUserId();
  if (userId === "local") return;
  try {
    await db.query(
      `INSERT INTO sessions (user_id, session_key, project, machine, status, last_seen)
       VALUES ($1, $2, $3, $4, 'active', NOW())
       ON CONFLICT (session_key) DO UPDATE
         SET project   = COALESCE(EXCLUDED.project, sessions.project),
             machine   = COALESCE(EXCLUDED.machine, sessions.machine),
             status    = 'active',
             last_seen = NOW()`,
      [userId, sessionKey, project || null, machine || null]
    );
  } catch (pgErr) {
    process.stderr.write(`[sessions] pgUpsertSession failed: ${pgErr.message}\n`);
  }
}

/**
 * Insert a session_log row and mark the parent session completed.
 * Silently no-ops when PG is not available.
 *
 * @param {object}   opts
 * @param {string}   opts.sessionKey
 * @param {string}   opts.project
 * @param {string}   opts.summary
 * @param {string[]} opts.learned
 * @param {string[]} opts.used
 * @param {string[]} opts.errors
 * @param {string[]} opts.next
 */
async function pgInsertSessionLog({ sessionKey, project, summary, learned, used, errors, next }) {
  const db = await getDb();
  if (!db.isAvailable()) return;
  const userId = await getUserId();
  if (userId === "local") return;
  try {
    const sessResult = await db.query(
      "SELECT id FROM sessions WHERE session_key = $1 LIMIT 1",
      [sessionKey]
    );
    const sessionId = sessResult.rows.length > 0 ? sessResult.rows[0].id : null;

    await db.query(
      `INSERT INTO session_logs
         (session_id, user_id, project, summary, learned, used, errors, next_items)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sessionId, userId, project || null, summary || "", learned, used, errors, next]
    );

    if (sessionId) {
      await db.query(
        `UPDATE sessions
            SET status = 'completed', ended_at = NOW(), summary = $1,
                learned = $2, used = $3, errors = $4, next_items = $5
          WHERE id = $6`,
        [summary || "", learned, used, errors, next, sessionId]
      );
    }
  } catch (pgErr) {
    process.stderr.write(`[sessions] pgInsertSessionLog failed: ${pgErr.message}\n`);
  }
}

// ── recall ────────────────────────────────────────────────────────────────────

export async function tool_recall({ query, max_results = 8 }) {
  const pullResult = gitPull();
  const results = await searchVault(query, max_results);

  if (!results.length) {
    logActivity("search", "recall", `"${query}" → 0 results (git: ${pullResult})`);
    return `VantaBrain recall: no notes matched "${query}"\ngit: ${pullResult}`;
  }

  logActivity("search", "recall", `"${query}" → ${results.length} notes (git: ${pullResult})`);

  const header = `VantaBrain recall: ${results.length} note(s) matched "${query}" · git: ${pullResult}\n${"─".repeat(60)}\n`;
  return header + results
    .map((r) => `[[${r.rel.replace(".md", "")}]]\n${compress(r.snippet)}\n`)
    .join("\n─────\n");
}

// ── remember ──────────────────────────────────────────────────────────────────

export async function tool_remember({ path: notePath, content, tags = [], append = false, wikilink = true }) {
  content = compress(content);
  const { notePath: finalPath, isNew } = await writeNoteContent({ path: notePath, content, tags, append, wikilink });
  const action = isNew ? "created" : append ? "appended" : "updated";
  logActivity("write", "remember", `${action}: ${finalPath}`);
  return `VantaBrain ${action}: ${finalPath}`;
}

// ── session_log ───────────────────────────────────────────────────────────────

export async function tool_session_log({ project, summary, learned = [], used = [], errors = [], next = [], sync = true }) {
  const notePath = todaySessionPath(project);
  const existing = readNoteSync(notePath);
  const ts_str = new Date().toLocaleTimeString();
  const machine = process.env.HOSTNAME || process.env.COMPUTERNAME || "unknown";

  summary = summary ? compress(summary) : summary;
  learned = learned.map((l) => compress(l));
  errors = errors.map((e) => compress(e));
  next = next.map((n) => compress(n));

  const learnedLinksCompressed = learned.map((l) => {
    const slug = l.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    return `- ${l} → [[learnings/${slug}]]`;
  });

  const block = [
    `\n## ${ts_str} [${machine}]`,
    summary ? `\n${summary}` : "",
    learnedLinksCompressed.length ? `\n### Learned\n${learnedLinksCompressed.join("\n")}` : "",
    used.length ? `\n### Used\n${used.map((u) => `- ${u}`).join("\n")}` : "",
    errors.length ? `\n### Errors & Fixes\n${errors.map((e) => `- ${e}`).join("\n")}` : "",
    next.length ? `\n### Next\n${next.map((n) => `- [ ] ${n}`).join("\n")}` : "",
  ].filter(Boolean).join("");

  // .md write (always happens)
  if (existing) {
    await writeNote(notePath, updateFrontmatterTimestamp(existing) + block);
  } else {
    const header = frontmatter(["session", project || "general"], { project: project || "general", machine });
    await writeNote(notePath, header + `# Session: ${new Date().toDateString()}\n` + block);
  }

  // ── PG session tracking ───────────────────────────────────────────────────
  let sessionKey = null;
  try {
    const liveModule = await import("./live.js");
    if (typeof liveModule.getSessionId === "function") {
      sessionKey = liveModule.getSessionId();
    }
  } catch (importErr) {
    process.stderr.write(`[sessions] could not import live.js for session key: ${importErr.message}\n`);
  }

  if (sessionKey) {
    await pgUpsertSession(sessionKey, project, machine);
  }
  await pgInsertSessionLog({
    sessionKey: sessionKey || "unknown",
    project,
    summary,
    learned,
    used,
    errors,
    next,
  });

  // Auto-stub learnings notes
  for (const l of learned) {
    try {
      const slug = l.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
      const lPath = `learnings/${slug}.md`;
      if (!readNoteSync(lPath)) {
        await writeNoteContent({
          path: lPath,
          content: frontmatter(["learning"]) + `# ${l}\n\n_Logged from session: ${notePath}_\n\n_Expand this note._`,
          tags: ["learning"],
          wikilink: false,
        });
      }
    } catch (stubErr) {
      process.stderr.write(`[session_log] learning stub error: ${stubErr.message}\n`);
    }
  }

  // GitHub Projects sync — safe execFileSync, no shell interpolation
  let ghResult = "";
  const VAULT = getVault();
  const ghProjectFile = path.join(VAULT, ".github-project");
  if (fs.existsSync(ghProjectFile)) {
    try {
      const parts = fs.readFileSync(ghProjectFile, "utf8").trim().split("/");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        process.stderr.write("[session_log] malformed .github-project file\n");
      } else {
        const [ghOrg, projectNum] = parts;
        if (next.length > 0) {
          for (const item of next) {
            const title = item.replace(/^- \[ \] /, "");
            try {
              execFileSync("gh", [
                "project", "item-add", projectNum,
                "--owner", ghOrg,
                "--title", title,
              ], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 10000 });
            } catch (ghErr) {
              process.stderr.write(`[session_log] gh project item-add failed: ${ghErr.message}\n`);
            }
          }
          ghResult = `\nGitHub project #${projectNum}: ${next.length} item(s) added`;
        }
      }
    } catch (ghFileErr) {
      process.stderr.write(`[session_log] GitHub project sync error: ${ghFileErr.message}\n`);
    }
  }

  // Git sync
  let syncResult = "";
  if (sync) {
    const gitOut = gitSync(`session: ${project || "general"} — ${summary.slice(0, 60)}`);
    syncResult = `\ngit: ${gitOut}`;
  }

  // ── CPR: auto-compress CLAUDE.md when sync=true (Phase 6) ────────────────
  let cprResult = "";
  if (sync) {
    try {
      const { checkAndCompress } = await import('./cpr.js');
      const cpr = await checkAndCompress(getVault());
      if (cpr.compressed) {
        cprResult = `\nCPR: compressed CLAUDE.md (${cpr.oldTokens} → ${cpr.newTokens} tokens)`;
      }
    } catch {
      // cpr.js not available or compression not needed
    }
  }

  const counts = [
    learned.length ? `${learned.length} learned` : "",
    used.length ? `${used.length} used` : "",
    errors.length ? `${errors.length} errors` : "",
    next.length ? `${next.length} next` : "",
  ].filter(Boolean).join(" · ");

  logActivity("log", "session_log", `${project || "general"} — ${counts}`);

  return [
    `VantaBrain session logged: ${notePath}`,
    `   Project: ${project || "general"}`,
    `   Summary: ${summary.slice(0, 80)}${summary.length > 80 ? "…" : ""}`,
    counts ? `   Items: ${counts}` : "",
    ghResult,
    syncResult,
    cprResult,
  ].filter(Boolean).join("\n");
}

// ── link_notes ────────────────────────────────────────────────────────────────

export async function tool_link_notes({ from_path, to_path, context }) {
  if (!from_path.endsWith(".md")) from_path += ".md";
  if (!to_path.endsWith(".md")) to_path += ".md";
  const content = readNoteSync(from_path);
  if (!content) return `VantaBrain: note not found: ${from_path}`;
  const link = context
    ? `\n\n## See also\n- [[${to_path.replace(".md", "")}]] — ${context}`
    : `\n- [[${to_path.replace(".md", "")}]]`;
  const updated = content.includes("## See also")
    ? updateFrontmatterTimestamp(content) + `\n- [[${to_path.replace(".md", "")}]]${context ? ` — ${context}` : ""}`
    : updateFrontmatterTimestamp(content) + link;
  await writeNote(from_path, updated);
  logActivity("link", "link_notes", `${path.basename(from_path, ".md")} → ${path.basename(to_path, ".md")}`);
  return `VantaBrain linked: [[${path.basename(from_path, ".md")}]] → [[${path.basename(to_path, ".md")}]]${context ? `\n   Context: ${context}` : ""}`;
}

// ── git tools ─────────────────────────────────────────────────────────────────

export function tool_git_sync({ message }) {
  const msg = message || `manual sync ${new Date().toISOString()}`;
  const result = gitSync(msg);
  logActivity("sync", "git_sync", result.split("\n")[0]);
  return `VantaBrain git sync\n${result}`;
}

export function tool_git_pull() {
  const result = gitPull();
  logActivity("pull", "git_pull", result);
  return `VantaBrain git pull: ${result}`;
}

// ── read / list / status ──────────────────────────────────────────────────────

export function tool_list_recent({ n = 15 }) {
  const notes = listRecent(n);
  logActivity("list", "list_recent", `${notes.length} notes`);
  return `VantaBrain recent notes (${notes.length}):\n` + notes.map((note, i) => `  ${i + 1}. ${note}`).join("\n");
}

export async function tool_read_note({ path: notePath }) {
  if (!notePath.endsWith(".md")) notePath += ".md";
  const content = await readNote(notePath);
  if (!content) return `VantaBrain: note not found: ${notePath}`;
  logActivity("read", "read_note", notePath);
  return `VantaBrain reading: ${notePath}\n${"─".repeat(60)}\n${content}`;
}

export function tool_vault_status() {
  const notes = allNotes();
  const recent = listRecent(5);
  const gitLog = gitExec(["log", "--oneline", "-5"]);
  const gitStatus = gitExec(["status", "--short"]) || "clean";
  const branch = gitExec(["rev-parse", "--abbrev-ref", "HEAD"]);

  const byDir = {};
  for (const n of notes) {
    const dir = n.split("/")[0];
    byDir[dir] = (byDir[dir] || 0) + 1;
  }

  const pgStatus = process.env.BRAIN_DB_URL
    ? "configured (connection pending first use)"
    : "not configured (BRAIN_DB_URL not set)";

  logActivity("status", "vault_status", `${notes.length} notes, git: ${branch}`);

  return [
    `VantaBrain Status`,
    `${"═".repeat(50)}`,
    `Vault:    ${getVault()}`,
    `Branch:   ${branch}`,
    `Git:      ${gitStatus}`,
    `Notes:    ${notes.length} total`,
    `PG:       ${pgStatus}`,
    ``,
    `Directory breakdown:`,
    ...Object.entries(byDir).sort().map(([d, c]) => `  ${d.padEnd(20)} ${c} note${c !== 1 ? "s" : ""}`),
    ``,
    `Recent activity:`,
    ...getActivityLog().slice(0, 8).map((l) => `  ${l}`),
    ``,
    `Recent notes:`,
    ...recent.map((n) => `  ${n}`),
    ``,
    `Last 5 commits:`,
    ...gitLog.split("\n").map((l) => `  ${l}`),
  ].join("\n");
}

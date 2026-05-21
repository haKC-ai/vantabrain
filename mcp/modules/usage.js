/**
 * usage.js — Token tailer for Claude Code session JSONL files.
 *
 * Parses ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl, sums tokens per
 * (profile, window), and persists to Neon. Pure parsing/tally functions are
 * exported for unit tests; the watcher and persistence layer are below.
 */

/**
 * Parse one JSONL line from a Claude Code session log.
 * Returns a usage event object, or null if the line is not an assistant
 * turn carrying token usage.
 *
 * @param {string} line - one line from a Claude Code session JSONL file
 * @returns {?{
 *   ts: string,
 *   model: string,
 *   input_tokens: number,
 *   cache_creation: number,
 *   cache_read: number,
 *   output_tokens: number,
 *   service_tier: ?string,
 *   request_id: ?string,
 *   session_id: string,
 *   cwd: string,
 *   total: number
 * }}
 */
export function parseJsonlLine(line) {
  if (!line || typeof line !== "string") return null;
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  if (d.type !== "assistant") return null;
  const u = d.message?.usage;
  if (!u) return null;

  const input_tokens   = Number(u.input_tokens   ?? 0);
  const cache_creation = Number(u.cache_creation_input_tokens ?? 0);
  const cache_read     = Number(u.cache_read_input_tokens     ?? 0);
  const output_tokens  = Number(u.output_tokens  ?? 0);

  return {
    ts:             d.timestamp,
    model:          d.message?.model ?? "unknown",
    input_tokens,
    cache_creation,
    cache_read,
    output_tokens,
    service_tier:   u.service_tier ?? null,
    request_id:     d.requestId ?? null,
    session_id:     d.sessionId,
    cwd:            d.cwd,
    total:          input_tokens + cache_creation + cache_read + output_tokens,
  };
}

const WINDOW_MS = {
  "5h":  5  * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d":  7  * 24 * 60 * 60 * 1000,
};

/**
 * Sum the `total` field across events that fall strictly inside each
 * rolling window ending at `now`. Boundary is exclusive: an event exactly
 * `window` ms old is excluded from that window.
 *
 * @param {Array<{ts: string, total: number}>} events
 * @param {Date} now
 * @returns {{ "5h": number, "24h": number, "7d": number }}
 */
export function tallyWindows(events, now) {
  const out = { "5h": 0, "24h": 0, "7d": 0 };
  const nowMs = now.getTime();
  for (const e of events) {
    const ageMs = nowMs - new Date(e.ts).getTime();
    for (const w of ["5h", "24h", "7d"]) {
      if (ageMs < WINDOW_MS[w]) out[w] += Number(e.total) || 0;
    }
  }
  return out;
}

export { WINDOW_MS };

/**
 * Initial cap estimates for a Claude Max plan, in tokens. These are seeds —
 * the Notification hook will recalibrate them as Claude Code surfaces real
 * % warnings. Sourced from observed Max plan limits as of 2026-04.
 */
export const DEFAULT_CAPS = {
  "5h":  3_000_000,    // ~3M tokens per 5h
  "24h": 10_000_000,   // ~10M per day
  "7d":  60_000_000,   // ~60M per week
};

/**
 * Percentage of cap consumed, two decimals.
 * @param {number} total
 * @param {number} cap
 * @returns {number}
 */
export function computePct(total, cap) {
  if (!cap || cap <= 0) return 0;
  return Math.round((Number(total) / Number(cap)) * 10000) / 100;
}

/**
 * Back-solve the real cap from an observed (total, pct) pair reported by
 * Claude Code's own % warning. Returns null if the inputs cannot be used
 * for calibration (e.g. zero usage, invalid pct).
 *
 * @param {number} total      - tokens currently consumed in the window
 * @param {number} observedPct - % Claude Code reported (1..100)
 * @returns {?number} integer cap in tokens
 */
export function recalibrateCap(total, observedPct) {
  if (!total || total <= 0) return null;
  if (!observedPct || observedPct <= 0 || observedPct > 100) return null;
  return Math.round(total / (observedPct / 100));
}

import { isAvailable as _dbAvailable, query as _dbQuery } from "../db.js";

/**
 * Insert one usage event for a profile. Dedupes on (user_id, profile,
 * request_id) — replays of the same JSONL line are no-ops.
 *
 * @param {string} userId
 * @param {string} profile
 * @param {object} ev - parseJsonlLine output (or notification synthetic)
 * @param {string} [source='jsonl']
 */
export async function persistEvent(userId, profile, ev, source = "jsonl") {
  if (!_dbAvailable()) return;
  await _dbQuery(
    `INSERT INTO usage_events
      (user_id, profile, ts, model, input_tokens, cache_creation,
       cache_read, output_tokens, service_tier, session_id, cwd, request_id, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (user_id, profile, request_id) DO NOTHING`,
    [
      userId, profile, ev.ts, ev.model,
      ev.input_tokens, ev.cache_creation, ev.cache_read, ev.output_tokens,
      ev.service_tier, ev.session_id, ev.cwd, ev.request_id, source,
    ]
  );
}

/**
 * Recompute usage_windows rows for a profile from the events table. Writes
 * one row per (profile, window). Reads the cap from the existing
 * usage_windows row if present, else falls back to DEFAULT_CAPS.
 *
 * @param {string} userId
 * @param {string} profile
 */
export async function recomputeWindows(userId, profile) {
  if (!_dbAvailable()) return;
  const now = new Date();
  for (const w of ["5h", "24h", "7d"]) {
    const since = new Date(now.getTime() - WINDOW_MS[w]).toISOString();
    const r = await _dbQuery(
      `SELECT COALESCE(SUM(input_tokens + cache_creation + cache_read + output_tokens), 0)::bigint AS t
         FROM usage_events
        WHERE user_id = $1 AND profile = $2 AND ts > $3`,
      [userId, profile, since]
    );
    const total = Number(r.rows[0].t);
    const capRow = await _dbQuery(
      `SELECT cap_tokens FROM usage_windows WHERE user_id = $1 AND profile = $2 AND "window" = $3`,
      [userId, profile, w]
    );
    const cap = capRow.rows[0]?.cap_tokens ? Number(capRow.rows[0].cap_tokens) : DEFAULT_CAPS[w];
    const pct = computePct(total, cap);
    await _dbQuery(
      `INSERT INTO usage_windows (user_id, profile, "window", total_tokens, cap_tokens, pct, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id, profile, "window")
       DO UPDATE SET total_tokens = EXCLUDED.total_tokens,
                     cap_tokens   = EXCLUDED.cap_tokens,
                     pct          = EXCLUDED.pct,
                     updated_at   = NOW()`,
      [userId, profile, w, total, cap, pct]
    );
  }
}

/**
 * Read the three usage_windows rows for a profile.
 * @returns {Promise<Record<string,{total:number, cap:number, pct:number}>>}
 */
export async function getWindows(userId, profile) {
  if (!_dbAvailable()) return {};
  const r = await _dbQuery(
    `SELECT "window", total_tokens, cap_tokens, pct
       FROM usage_windows
      WHERE user_id = $1 AND profile = $2`,
    [userId, profile]
  );
  const out = {};
  for (const row of r.rows) {
    out[row.window] = {
      total: Number(row.total_tokens),
      cap:   Number(row.cap_tokens),
      pct:   Number(row.pct),
    };
  }
  return out;
}

import fs from "node:fs";
import path from "node:path";

/**
 * Convert an absolute filesystem path into Claude Code's project-dir name
 * convention (slashes → dashes, leading slash becomes leading dash).
 * @param {string} cwd
 * @returns {string}
 */
export function encodeCwd(cwd) {
  return cwd.replace(/\//g, "-");
}

/**
 * Find the newest non-agent session JSONL file in a Claude Code project
 * directory. Used as a fallback when BRAIN_SESSION_ID isn't set.
 *
 * @param {string} projectDir - absolute path under ~/.claude/projects
 * @returns {?string} absolute path to the newest .jsonl, or null
 */
export function findActiveSessionFile(projectDir) {
  if (!fs.existsSync(projectDir)) return null;
  const entries = fs.readdirSync(projectDir, { withFileTypes: true });
  let best = null;
  let bestMtime = -1;
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!e.name.endsWith(".jsonl")) continue;
    if (e.name.startsWith("agent-")) continue;
    const full = path.join(projectDir, e.name);
    const m = fs.statSync(full).mtimeMs;
    if (m > bestMtime) { best = full; bestMtime = m; }
  }
  return best;
}

/**
 * Start tailing a JSONL file. Calls `onEvent(parsedEvent)` for every
 * assistant turn appended after this call. Returns an opaque handle for
 * stopWatcher().
 *
 * Implementation: tracks byte offset, re-reads on fs.watch change events.
 * Skips lines we've already processed.
 *
 * @param {string} filePath
 * @param {(ev: object) => void} onEvent
 * @returns {Promise<{filePath:string, watcher:fs.FSWatcher, offset:number, buffer:string}>}
 */
export async function startWatcher(filePath, onEvent) {
  const handle = {
    filePath,
    watcher: null,
    offset:  fs.existsSync(filePath) ? fs.statSync(filePath).size : 0,
    buffer:  "",
    onEvent,
  };

  const drain = () => {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size <= handle.offset) return;
    const fd = fs.openSync(filePath, "r");
    try {
      const len = stat.size - handle.offset;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, handle.offset);
      handle.offset = stat.size;
      handle.buffer += buf.toString("utf8");
      const lines = handle.buffer.split("\n");
      handle.buffer = lines.pop() || "";
      for (const line of lines) {
        const ev = parseJsonlLine(line);
        if (ev) onEvent(ev);
      }
    } finally {
      fs.closeSync(fd);
    }
  };

  // Watch the parent directory and filter by basename. Watching a specific
  // file is unreliable on macOS (FSEvents does not deliver change events for
  // a single-file watch), so we watch the containing dir instead.
  const dir  = path.dirname(filePath);
  const base = path.basename(filePath);
  handle.watcher = fs.watch(dir, { persistent: false }, (_ev, name) => {
    if (name === base) drain();
  });
  // initial drain in case bytes already exist past offset 0
  drain();
  return handle;
}

/** Stop a watcher handle returned by startWatcher. */
export async function stopWatcher(handle) {
  if (handle?.watcher) handle.watcher.close();
}

/**
 * Vault helpers — note CRUD, search, path safety.
 *
 * PostgreSQL integration (Phase 2 write-through):
 * - When BRAIN_DB_URL is set, every write goes to PG first, then .md.
 * - Reads try PG first, fall back to .md file.
 * - Full-text search uses tsvector when PG is available; falls back to O(n) scan.
 * - If PG is unavailable the module behaves exactly as before (pure .md mode).
 * - PG failures are always non-fatal — .md writes always complete.
 *
 * Multi-tenant note: user_id is hardcoded to DEFAULT_USER_ID for Phase 2.
 * Phase 5 will introduce proper auth and per-user routing.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Default single-user UUID — fallback when auth is not available.
const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";

// ── Multi-tenant helper (Phase 5) ───────────────────────────────────────────
/**
 * Resolve the current user_id. When auth.js is available and returns a valid
 * user, use their UUID. Otherwise fall back to DEFAULT_USER_ID for local/solo
 * mode, or 'local' when PG is not configured at all.
 *
 * @returns {Promise<string>} user UUID or 'local'
 */
export async function getUserId() {
  try {
    const { getUser } = await import('../auth.js');
    const user = await getUser();
    if (user && user.id) return user.id;
  } catch {
    // auth.js not available — expected in solo mode
  }
  // If PG is available, use the default solo user; otherwise 'local'
  const db = await getDb();
  return db.isAvailable() ? DEFAULT_USER_ID : 'local';
}

// Lazily resolved db module. Set to a sentinel until first use.
let _db = null;

/**
 * Lazily import db.js and cache it. Returns the module or a no-op shim
 * if pg is not installed or BRAIN_DB_URL is absent.
 */
async function getDb() {
  if (_db !== null) return _db;
  try {
    const mod = await import("../db.js");
    _db = mod;
  } catch (importErr) {
    process.stderr.write(`[vault] db module not loadable, using .md-only mode: ${importErr.message}\n`);
    _db = { isAvailable: () => false };
  }
  return _db;
}

// Kick off lazy import at module load so the pool is warm before first use.
getDb().catch(() => {});

let VAULT;
let WRITE_MD = process.env.WRITE_MD !== "false";

export function initVault(vaultPath) {
  VAULT = path.resolve(vaultPath);
}

export function getVault() {
  return VAULT;
}

export function setWriteMd(enabled) {
  WRITE_MD = enabled;
}

export function getWriteMd() {
  return WRITE_MD;
}

/**
 * Validate and resolve a vault-relative path.
 * Rejects any path that escapes the vault via traversal (../).
 */
export function safePath(relPath) {
  const resolved = path.resolve(VAULT, relPath);
  if (!resolved.startsWith(VAULT + path.sep) && resolved !== VAULT) {
    throw new Error(`Path traversal blocked: ${relPath}`);
  }
  return resolved;
}

export function vaultPath(...parts) {
  const rel = path.join(...parts);
  return safePath(rel);
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Compute SHA-256 hex digest of a UTF-8 string.
 *
 * @param {string} content
 * @returns {string}
 */
function sha256(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Extract the first # heading as the note title, or fall back to the basename.
 *
 * @param {string} content
 * @param {string} relPath
 * @returns {string}
 */
function extractTitle(content, relPath) {
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : path.basename(relPath, ".md");
}

/**
 * Minimal YAML frontmatter parser.
 * Returns the raw key-value object and a resolved tags array.
 * Never throws — returns empty objects on any parse error.
 *
 * @param {string} content
 * @returns {{ fm: Object, tags: string[] }}
 */
function parseFrontmatter(content) {
  try {
    if (!content.startsWith("---")) return { fm: {}, tags: [] };
    const end = content.indexOf("\n---\n", 4);
    if (end === -1) return { fm: {}, tags: [] };
    const block = content.slice(4, end);
    const fm = {};
    for (const line of block.split("\n")) {
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      fm[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
    let tags = [];
    if (fm.tags) {
      const raw = fm.tags.replace(/^\[/, "").replace(/\]$/, "");
      tags = raw.split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
    return { fm, tags };
  } catch (parseErr) {
    return { fm: {}, tags: [] };
  }
}

// ── PG write-through helpers ──────────────────────────────────────────────────

/**
 * Upsert a note into the `notes` table.
 * This is always best-effort — any PG error is logged and swallowed.
 *
 * @param {string} relPath
 * @param {string} content
 */
async function pgUpsertNote(relPath, content) {
  const db = await getDb();
  if (!db.isAvailable()) return;

  const userId = await getUserId();
  if (userId === 'local') return;

  const hash = sha256(content);
  const title = extractTitle(content, relPath);
  const { fm, tags } = parseFrontmatter(content);

  try {
    await db.query(
      `INSERT INTO notes (user_id, rel_path, title, content, frontmatter, tags, file_hash, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (user_id, rel_path) DO UPDATE
         SET title       = EXCLUDED.title,
             content     = EXCLUDED.content,
             frontmatter = EXCLUDED.frontmatter,
             tags        = EXCLUDED.tags,
             file_hash   = EXCLUDED.file_hash,
             updated_at  = NOW()`,
      [userId, relPath, title, content, JSON.stringify(fm), tags, hash]
    );
  } catch (pgErr) {
    process.stderr.write(`[vault] pgUpsertNote failed (${relPath}): ${pgErr.message}\n`);
  }
}

/**
 * Read note content from the `notes` table.
 * Returns null when PG is unavailable or the note does not exist.
 *
 * @param {string} relPath
 * @returns {Promise<string|null>}
 */
async function pgReadNote(relPath) {
  const db = await getDb();
  if (!db.isAvailable()) return null;
  const userId = await getUserId();
  if (userId === 'local') return null;
  try {
    const result = await db.query(
      "SELECT content FROM notes WHERE user_id = $1 AND rel_path = $2 LIMIT 1",
      [userId, relPath]
    );
    return result.rows.length > 0 ? result.rows[0].content : null;
  } catch (pgErr) {
    process.stderr.write(`[vault] pgReadNote failed (${relPath}): ${pgErr.message}\n`);
    return null;
  }
}

// ── Public note I/O ───────────────────────────────────────────────────────────

/**
 * Write a note with write-through: PG upsert first, then .md file.
 * PG failure is non-fatal — the .md write always happens.
 *
 * @param {string} relPath
 * @param {string} content
 * @returns {Promise<string>} resolved absolute path of the .md file
 */
export async function writeNote(relPath, content) {
  await pgUpsertNote(relPath, content);
  if (WRITE_MD) {
    const full = safePath(relPath);
    ensureDir(path.dirname(full));
    fs.writeFileSync(full, content, "utf8");
    return full;
  }
  return safePath(relPath);
}

/**
 * Synchronous write for legacy callers that cannot await.
 * PG upsert is fire-and-forget in the background.
 * The .md file is written synchronously before returning.
 *
 * @param {string} relPath
 * @param {string} content
 * @returns {string} resolved absolute path
 */
export function writeNoteSync(relPath, content) {
  pgUpsertNote(relPath, content).catch((err) => {
    process.stderr.write(`[vault] background pgUpsertNote error (${relPath}): ${err.message}\n`);
  });
  if (WRITE_MD) {
    const full = safePath(relPath);
    ensureDir(path.dirname(full));
    fs.writeFileSync(full, content, "utf8");
    return full;
  }
  return safePath(relPath);
}

/**
 * Read a note: PG first, .md file fallback.
 *
 * @param {string} relPath
 * @returns {Promise<string|null>}
 */
export async function readNote(relPath) {
  const pgContent = await pgReadNote(relPath);
  if (pgContent !== null) return pgContent;
  const full = safePath(relPath);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8");
}

/**
 * Synchronous read — always reads from .md file.
 * Used by legacy / synchronous callers.
 *
 * @param {string} relPath
 * @returns {string|null}
 */
export function readNoteSync(relPath) {
  const full = safePath(relPath);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8");
}

export function allNotes() {
  const files = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "_status.md") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) {
        files.push(path.relative(VAULT, full));
      }
    }
  }
  walk(VAULT);
  return files;
}

export function noteSlug(relPath) {
  return path.basename(relPath, ".md");
}

export function injectWikilinks(content, skipSlug) {
  const notes = allNotes();
  let result = content;
  for (const note of notes) {
    const slug = noteSlug(note);
    if (slug === skipSlug) continue;
    if (slug.length < 4) continue;
    if (result.includes(`[[${slug}]]`)) continue;
    const escaped = slug.replace(/[-]/g, "[-\\s]?").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<!\\[\\[)(?<![\\w/])${escaped}(?![\\w]])`, "i");
    if (re.test(result)) {
      result = result.replace(re, `[[${slug}]]`);
    }
  }
  return result;
}

export function frontmatter(tags = [], extra = {}) {
  const now = new Date().toISOString();
  const lines = ["---"];
  lines.push(`created: ${now}`);
  lines.push(`updated: ${now}`);
  if (tags.length) lines.push(`tags: [${tags.map((t) => `"${t}"`).join(", ")}]`);
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${JSON.stringify(v)}`);
  lines.push("---\n");
  return lines.join("\n");
}

export function updateFrontmatterTimestamp(content) {
  return content.replace(/^updated: .+$/m, `updated: ${new Date().toISOString()}`);
}

// ── Search ────────────────────────────────────────────────────────────────────

/**
 * Full-text search vault.
 *
 * Uses PG tsvector + plainto_tsquery when available (instant, ranked).
 * Falls back to synchronous .md file scan when PG is not available or
 * when PG returns zero rows (handles newly written but unindexed notes).
 *
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<Array<{rel: string, hits: number, snippet: string}>>}
 */
export async function searchVault(query, maxResults = 10) {
  const db = await getDb();
  if (db.isAvailable()) {
    const userId = await getUserId();
    if (userId === 'local') return _fileSearch(query, maxResults);
    try {
      const result = await db.query(
        `SELECT rel_path,
                ts_rank(content_tsv, plainto_tsquery('english', $1)) AS rank,
                content
         FROM notes
         WHERE user_id = $2
           AND content_tsv @@ plainto_tsquery('english', $1)
         ORDER BY rank DESC
         LIMIT $3`,
        [query, userId, maxResults]
      );
      if (result.rows.length > 0) {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        return result.rows.map((row) => ({
          rel: row.rel_path,
          hits: Math.round(row.rank * 1000),
          snippet: extractSnippet(row.content, terms[0] || ""),
        }));
      }
      // PG returned zero rows — fall through to file scan so unindexed notes
      // (e.g. written before backfill was run) are still discoverable.
    } catch (pgErr) {
      process.stderr.write(`[vault] pgSearch failed, falling back to file scan: ${pgErr.message}\n`);
    }
  }

  return _fileSearch(query, maxResults);
}

/**
 * Synchronous .md file scan — the original O(n) implementation.
 * Exported so backfill.js can use it without touching the async path.
 *
 * @param {string} query
 * @param {number} maxResults
 * @returns {Array<{rel: string, hits: number, snippet: string}>}
 */
export function searchVaultSync(query, maxResults = 10) {
  return _fileSearch(query, maxResults);
}

function _fileSearch(query, maxResults) {
  const results = [];
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  for (const rel of allNotes()) {
    const full = safePath(rel);
    const content = fs.readFileSync(full, "utf8");
    const lower = content.toLowerCase();
    const hits = terms.filter((t) => lower.includes(t)).length;
    if (hits > 0) {
      results.push({ rel, hits, snippet: extractSnippet(content, terms[0]) });
    }
  }
  return results.sort((a, b) => b.hits - a.hits).slice(0, maxResults);
}

function extractSnippet(content, term) {
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(term)) {
      return lines.slice(Math.max(0, i - 1), i + 5).join("\n");
    }
  }
  return lines.slice(0, 6).join("\n");
}

export function listRecent(n = 20) {
  return allNotes()
    .map((rel) => ({ rel, mtime: fs.statSync(safePath(rel)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, n)
    .map((f) => f.rel);
}

export function todaySessionPath(project) {
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const slug = (project || "general").replace(/[^a-zA-Z0-9_-]/g, "-");
  return `sessions/${date}_${slug}.md`;
}

/**
 * Shared note-write logic used by kernel.js (tool_learn) and sessions.js
 * (tool_remember). Extracted here to break circular imports.
 *
 * Async so PG write-through completes before returning. Callers that truly
 * cannot await should use the sync variants directly.
 *
 * @param {object}   opts
 * @param {string}   opts.path     - vault-relative path
 * @param {string}   opts.content  - note body
 * @param {string[]} [opts.tags]
 * @param {boolean}  [opts.append]
 * @param {boolean}  [opts.wikilink]
 * @returns {Promise<{notePath: string, isNew: boolean}>}
 */
export async function writeNoteContent({ path: notePath, content, tags = [], append = false, wikilink = true }) {
  if (!notePath.endsWith(".md")) notePath += ".md";
  const slug = noteSlug(notePath);
  // Use sync read so we don't need to await here — the existing file is
  // already on disk; PG may lag behind but we only need the current state.
  const existing = readNoteSync(notePath);
  const isNew = !existing;
  const linkedContent = (wikilink && WRITE_MD) ? injectWikilinks(content, slug) : content;

  let final;
  if (append && existing) {
    final = updateFrontmatterTimestamp(existing) + "\n" + linkedContent;
  } else if (existing) {
    const fmEnd = existing.indexOf("\n---\n", 4);
    if (fmEnd !== -1) {
      final = updateFrontmatterTimestamp(existing.slice(0, fmEnd + 5)) + "\n" + linkedContent;
    } else {
      final = frontmatter(tags) + linkedContent;
    }
  } else {
    final = frontmatter(tags) + linkedContent;
  }

  await writeNote(notePath, final);
  return { notePath, isNew };
}

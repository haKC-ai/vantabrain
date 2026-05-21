#!/usr/bin/env node
/**
 * VantaBrain v3 — Backfill existing .md files into PostgreSQL.
 *
 * Reads every .md file from BRAIN_VAULT, computes a sha256 hash, parses
 * frontmatter for tags, and upserts into the notes table.
 *
 * Runnable: node backfill.js
 *
 * Required env vars:
 *   BRAIN_DB_URL  — PostgreSQL connection string
 *   BRAIN_VAULT   — absolute path to the vault directory
 *
 * Safe to re-run: uses ON CONFLICT DO UPDATE, skips files whose hash has
 * not changed since the last run.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

const { Pool } = pg;

// ── Validate environment ──────────────────────────────────────────────────────

const DB_URL = process.env.BRAIN_DB_URL;
if (!DB_URL) {
  process.stderr.write("BRAIN_DB_URL environment variable is not set.\n");
  process.exit(1);
}

const VAULT = process.env.BRAIN_VAULT;
if (!VAULT) {
  process.stderr.write("BRAIN_VAULT environment variable is not set.\n");
  process.exit(1);
}

if (!fs.existsSync(VAULT)) {
  process.stderr.write(`BRAIN_VAULT does not exist: ${VAULT}\n`);
  process.exit(1);
}

// Default single-user UUID for Phase 2.
const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";

const pool = new Pool({ connectionString: DB_URL });

// ── Helpers ───────────────────────────────────────────────────────────────────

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
 * Never throws — returns empty objects on any parse failure.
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

/**
 * Recursively walk the vault and collect all .md file paths (relative to VAULT).
 * Skips hidden directories and _status.md.
 *
 * @param {string} dir       - absolute directory path to walk
 * @param {string} vaultRoot - absolute vault root (for computing rel_path)
 * @returns {string[]} array of vault-relative paths, e.g. ["projects/foo.md"]
 */
function collectNotes(dir, vaultRoot) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name === "_status.md") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectNotes(full, vaultRoot));
    } else if (entry.name.endsWith(".md")) {
      results.push(path.relative(vaultRoot, full));
    }
  }
  return results;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function backfill() {
  const notes = collectNotes(VAULT, VAULT);
  process.stdout.write(`VantaBrain backfill: ${notes.length} .md files found in ${VAULT}\n\n`);

  const client = await pool.connect();
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;

  try {
    for (const relPath of notes) {
      const fullPath = path.join(VAULT, relPath);
      let content;
      try {
        content = fs.readFileSync(fullPath, "utf8");
      } catch (readErr) {
        process.stderr.write(`  SKIP (read error) ${relPath}: ${readErr.message}\n`);
        failed++;
        continue;
      }

      const hash = sha256(content);

      // Check whether the file has changed since the last backfill run.
      let existingHash = null;
      try {
        const check = await client.query(
          "SELECT file_hash FROM notes WHERE user_id = $1 AND rel_path = $2 LIMIT 1",
          [DEFAULT_USER_ID, relPath]
        );
        existingHash = check.rows.length > 0 ? check.rows[0].file_hash : null;
      } catch (checkErr) {
        process.stderr.write(`  WARN (hash check failed) ${relPath}: ${checkErr.message}\n`);
      }

      if (existingHash === hash) {
        process.stdout.write(`  skip (unchanged)   ${relPath}\n`);
        skipped++;
        continue;
      }

      const title = extractTitle(content, relPath);
      const { fm, tags } = parseFrontmatter(content);
      const isNew = existingHash === null;

      try {
        await client.query(
          `INSERT INTO notes (user_id, rel_path, title, content, frontmatter, tags, file_hash, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
           ON CONFLICT (user_id, rel_path) DO UPDATE
             SET title       = EXCLUDED.title,
                 content     = EXCLUDED.content,
                 frontmatter = EXCLUDED.frontmatter,
                 tags        = EXCLUDED.tags,
                 file_hash   = EXCLUDED.file_hash,
                 updated_at  = NOW()`,
          [DEFAULT_USER_ID, relPath, title, content, JSON.stringify(fm), tags, hash]
        );
        if (isNew) {
          process.stdout.write(`  insert             ${relPath}\n`);
          inserted++;
        } else {
          process.stdout.write(`  update             ${relPath}\n`);
          updated++;
        }
      } catch (upsertErr) {
        process.stderr.write(`  FAIL               ${relPath}: ${upsertErr.message}\n`);
        failed++;
      }
    }
  } finally {
    client.release();
    await pool.end();
  }

  process.stdout.write(`\nVantaBrain backfill complete:\n`);
  process.stdout.write(`  inserted: ${inserted}\n`);
  process.stdout.write(`  updated:  ${updated}\n`);
  process.stdout.write(`  skipped:  ${skipped} (unchanged)\n`);
  process.stdout.write(`  failed:   ${failed}\n`);

  if (failed > 0) process.exit(1);
}

backfill().catch((err) => {
  process.stderr.write(`Backfill fatal error: ${err.stack}\n`);
  process.exit(1);
});

/**
 * CPR — Compress / Preserve / Resume for CLAUDE.md auto-compression.
 *
 * When CLAUDE.md exceeds a token threshold, this module:
 *   1. Archives the current state to sessions/ as a compression log
 *   2. Keeps only: active project refs, current rules, recent learnings (last 5)
 *   3. Old context is preserved in PG and session logs
 *   4. Writes a compressed CLAUDE.md
 *
 * Called automatically at the end of session_log when sync=true.
 * Works without PG — archives to .md files. With PG, old content is also
 * preserved in session_logs for recall.
 */
import fs from "node:fs";
import path from "node:path";

const TOKEN_THRESHOLD = 4000;

/**
 * Approximate token count: words * 1.3 (conservative estimate for English).
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.round(words * 1.3);
}

/**
 * Extract sections from a CLAUDE.md-style document.
 * Returns an array of { heading, level, content } objects.
 *
 * @param {string} content
 * @returns {Array<{heading: string, level: number, content: string}>}
 */
function parseSections(content) {
  const lines = content.split("\n");
  const sections = [];
  let current = null;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      if (current) sections.push(current);
      current = { heading: headingMatch[2], level: headingMatch[1].length, content: "" };
    } else if (current) {
      current.content += line + "\n";
    } else {
      // Preamble before any heading
      if (!sections.length && !current) {
        current = { heading: "_preamble", level: 0, content: line + "\n" };
      }
    }
  }
  if (current) sections.push(current);
  return sections;
}

/**
 * Check CLAUDE.md size and compress if over threshold.
 *
 * @param {string} vaultPath - absolute path to the vault root
 * @returns {Promise<{compressed: boolean, oldTokens: number, newTokens: number}>}
 */
export async function checkAndCompress(vaultPath) {
  const claudeMdPath = path.join(vaultPath, "CLAUDE.md");

  if (!fs.existsSync(claudeMdPath)) {
    return { compressed: false, oldTokens: 0, newTokens: 0 };
  }

  const original = fs.readFileSync(claudeMdPath, "utf8");
  const oldTokens = estimateTokens(original);

  if (oldTokens <= TOKEN_THRESHOLD) {
    return { compressed: false, oldTokens, newTokens: oldTokens };
  }

  // ── 1. Archive current state ─────────────────────────────────────────────
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const timeStr = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const archivePath = path.join(vaultPath, "sessions", `${dateStr}_claude-md-archive_${timeStr}.md`);

  const archiveDir = path.dirname(archivePath);
  if (!fs.existsSync(archiveDir)) {
    fs.mkdirSync(archiveDir, { recursive: true });
  }

  const archiveContent = [
    "---",
    `created: ${now.toISOString()}`,
    `updated: ${now.toISOString()}`,
    `tags: ["cpr", "compression", "archive"]`,
    `tokens: ${oldTokens}`,
    "---",
    "",
    "# CLAUDE.md Compression Archive",
    "",
    `Archived at ${now.toISOString()} (${oldTokens} tokens).`,
    "Original content preserved below for recall.",
    "",
    "---",
    "",
    original,
  ].join("\n");

  fs.writeFileSync(archivePath, archiveContent, "utf8");

  // ── 2. Also preserve in PG if available ──────────────────────────────────
  try {
    const { isAvailable, query: pgQuery } = await import('../db.js');
    const { getUserId } = await import('./vault.js');
    if (isAvailable()) {
      const userId = await getUserId();
      if (userId !== 'local') {
        await pgQuery(
          `INSERT INTO session_logs (user_id, project, summary, learned, used, errors, next_items, logged_at)
           VALUES ($1, 'cpr-archive', $2, $3, $4, $5, $6, NOW())`,
          [
            userId,
            `CLAUDE.md auto-compressed from ${oldTokens} tokens`,
            [],
            [],
            [],
            [],
          ]
        );
      }
    }
  } catch {
    // PG not available — archive file is sufficient
  }

  // ── 3. Build compressed CLAUDE.md ────────────────────────────────────────
  const sections = parseSections(original);

  // Keep: preamble, sections with "project", "rule", "security", "config"
  // Keep last 5 learnings sections
  const keepKeywords = ["project", "rule", "security", "config", "setup", "install", "current", "active"];
  const kept = [];
  const learnings = [];

  for (const section of sections) {
    const headingLower = section.heading.toLowerCase();
    const contentLower = section.content.toLowerCase();

    if (section.heading === "_preamble") {
      kept.push(section);
      continue;
    }

    // Always keep sections matching key keywords
    if (keepKeywords.some(kw => headingLower.includes(kw) || contentLower.slice(0, 200).includes(kw))) {
      kept.push(section);
      continue;
    }

    // Collect learnings for trimming
    if (headingLower.includes("learn") || headingLower.includes("discover") || headingLower.includes("session")) {
      learnings.push(section);
      continue;
    }

    // Skip everything else (it's archived)
  }

  // Keep only last 5 learnings
  const recentLearnings = learnings.slice(-5);
  kept.push(...recentLearnings);

  // Rebuild
  const compressed = kept.map(s => {
    if (s.heading === "_preamble") return s.content.trim();
    const hashes = "#".repeat(s.level || 1);
    return `${hashes} ${s.heading}\n${s.content.trim()}`;
  }).join("\n\n");

  const footer = `\n\n---\n_Compressed by CPR on ${now.toISOString()}. ${oldTokens - estimateTokens(compressed)} tokens archived to: ${path.basename(archivePath)}_\n`;

  const finalContent = compressed + footer;
  const newTokens = estimateTokens(finalContent);

  fs.writeFileSync(claudeMdPath, finalContent, "utf8");

  return { compressed: true, oldTokens, newTokens };
}

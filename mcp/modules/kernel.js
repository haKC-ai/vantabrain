/**
 * Kernel tools — get_kernel, learn, track_pattern, update_kernel.
 *
 * Phase 5: Multi-tenant scoping via getUserId().
 * Phase 6: CPR confidence scoring — patterns stored in PG with confidence
 *          counters, bumped on re-track. get_kernel returns high-confidence first.
 */
import path from "node:path";
import { compress } from "../compress.js";
import { readNote, readNoteSync, writeNote, writeNoteSync, noteSlug, injectWikilinks, frontmatter, updateFrontmatterTimestamp, writeNoteContent, getUserId, allNotes, getWriteMd } from "./vault.js";
import { gitPull } from "./git.js";
import { logActivity } from "./activity.js";

// ── learn-time dedup helpers ─────────────────────────────────────────────────
//
// `tool_learn` used to always create a new file. That produced duplicate
// learnings whose slugs differed only by a leading project token (e.g.
// `<projectA>_<topic>` and `<projectB>_<topic>`). To make `learn` idempotent
// on content, we look for an existing learning with a similar slug and
// append to it instead of creating a parallel file. The user can opt out
// with `force_new`.

function _slugTokens(slug) {
  return new Set(
    slug
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .split(/[-_\s]+/)
      .map((t) => t.toLowerCase())
      .filter((t) => t.length >= 2)
  );
}

function _jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Find an existing learnings/*.md whose slug is similar enough to `newSlug`
 * to be considered the same topic. Returns the vault-relative path of the
 * best match, or null when nothing clears the threshold.
 */
function _findSimilarLearning(newSlug, threshold = 0.7) {
  const target = _slugTokens(newSlug);
  if (target.size === 0) return null;
  let bestPath = null;
  let bestSim = 0;
  for (const rel of allNotes()) {
    if (!rel.startsWith("learnings/")) continue;
    const slug = noteSlug(rel);
    if (slug === newSlug) continue; // exact match handled by writeNoteContent
    const sim = _jaccard(target, _slugTokens(slug));
    if (sim >= threshold && sim > bestSim) {
      bestSim = sim;
      bestPath = rel;
    }
  }
  return bestPath ? { path: bestPath, sim: bestSim } : null;
}

export async function tool_get_kernel() {
  const pullResult = gitPull();

  let indexResult = "";
  if (getWriteMd()) {
    try {
      const { tool_vault_index } = await import("./wiki.js");
      indexResult = await tool_vault_index();
    } catch (err) {
      indexResult = `index refresh skipped: ${err.message}`;
    }
  } else {
    indexResult = "skipped (PG-only mode)";
  }

  const kernelFiles = [
    "_kernel/identity.md",
    "_kernel/patterns.md",
    "_kernel/anti-patterns.md",
    "_kernel/tools.md",
    "_kernel/rules.md",
  ];
  const parts = [];
  const loaded = [];
  for (const f of kernelFiles) {
    const content = readNoteSync(f);
    if (content) {
      parts.push(`# ${f}\n${content}`);
      loaded.push(path.basename(f, ".md"));
    }
  }
  if (!parts.length) return "VantaBrain kernel empty. Run onboard.sh.";

  // ── PG: load patterns sorted by confidence DESC (Phase 6) ────────────────
  let pgPatternsSection = "";
  try {
    const { isAvailable, query: pgQuery } = await import('../db.js');
    if (isAvailable()) {
      const userId = await getUserId();
      if (userId !== 'local') {
        const patternsRes = await pgQuery(
          `SELECT name, description, example, confidence FROM patterns
           WHERE user_id = $1 AND is_anti = false
           ORDER BY confidence DESC`,
          [userId]
        );
        const antiRes = await pgQuery(
          `SELECT name, description, example, confidence FROM patterns
           WHERE user_id = $1 AND is_anti = true
           ORDER BY confidence DESC`,
          [userId]
        );

        if (patternsRes.rows.length > 0) {
          const pLines = patternsRes.rows.map(r =>
            `## ${r.name} (confidence: ${r.confidence})\n${r.description}${r.example ? `\n\`\`\`\n${r.example}\n\`\`\`` : ""}`
          );
          pgPatternsSection += `\n\n# Patterns (PG, by confidence)\n${pLines.join("\n\n")}`;
        }
        if (antiRes.rows.length > 0) {
          const aLines = antiRes.rows.map(r =>
            `## ${r.name} (confidence: ${r.confidence})\n${r.description}${r.example ? `\n\`\`\`\n${r.example}\n\`\`\`` : ""}`
          );
          pgPatternsSection += `\n\n# Anti-Patterns (PG, by confidence)\n${aLines.join("\n\n")}`;
        }
      }
    }
  } catch {
    // PG not available — .md patterns only
  }

  logActivity("kernel", "get_kernel", `loaded: ${loaded.join(", ")} (git: ${pullResult})`);

  const header =
    `VantaBrain kernel loaded · git: ${pullResult}\n` +
    `   Files: ${loaded.join(", ")}\n` +
    `   Index: ${indexResult}\n` +
    `   Read index.md to see what wiki pages already exist before writing.\n` +
    `${"═".repeat(60)}\n\n`;
  return header + parts.join("\n\n---\n\n") + pgPatternsSection;
}

export async function tool_learn({ topic, content, tags = [], force_new = false }) {
  content = compress(content);
  const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const exactPath = `learnings/${slug}.md`;
  const exactExists = !!readNoteSync(exactPath);

  // 1) Exact slug exists → fall through to writeNoteContent's
  //    update-existing branch (the original path).
  // 2) No exact, no force_new → look for a near-duplicate learning and
  //    append a dated section to it instead of creating a parallel file.
  // 3) Otherwise → create a new file.
  if (!exactExists && !force_new) {
    const match = _findSimilarLearning(slug);
    if (match) {
      const stamp = new Date().toISOString().slice(0, 10);
      const block =
        `\n\n## ${stamp} — ${topic}\n\n${content}\n` +
        `\n_(merged via \`learn\`; original topic slug: \`${slug}\`)_\n`;
      const linked = injectWikilinks(block, noteSlug(match.path));
      await writeNoteContent({
        path: match.path,
        content: linked,
        tags: ["learning", ...tags],
        append: true,
        wikilink: false,
      });
      logActivity(
        "learn",
        "learn",
        `merged: ${slug} → ${match.path} (sim ${match.sim.toFixed(2)})`
      );
      return (
        `VantaBrain learning merged into ${match.path} ` +
        `(slug similarity ${match.sim.toFixed(2)}). ` +
        `Pass force_new=true to file as a separate learning.`
      );
    }
  }

  const linked = injectWikilinks(`# ${topic}\n\n${content}`, slug);
  await writeNoteContent({
    path: exactPath,
    content: linked,
    tags: ["learning", ...tags],
    wikilink: false,
  });
  logActivity("learn", "learn", `${exactExists ? "updated" : "new"}: ${slug}`);
  return `VantaBrain learning ${exactExists ? "updated" : "saved"}: ${exactPath}`;
}

export async function tool_track_pattern({ name, description, example, anti = false }) {
  const file = anti ? "_kernel/anti-patterns.md" : "_kernel/patterns.md";
  const existing = readNoteSync(file) || frontmatter(["kernel", "patterns"]) + (anti ? "# Anti-Patterns\n" : "# Patterns\n");
  const block = `\n## ${name}\n${description}${example ? `\n\`\`\`\n${example}\n\`\`\`` : ""}\n`;
  // Always write to .md for Obsidian compatibility
  writeNoteSync(file, existing + block);

  // ── PG: confidence scoring (Phase 6 CPR) ─────────────────────────────────
  let confidence = 1;
  try {
    const { isAvailable, query: pgQuery } = await import('../db.js');
    if (isAvailable()) {
      const userId = await getUserId();
      if (userId !== 'local') {
        // Check if pattern with same name exists — if so, bump confidence
        const check = await pgQuery(
          `SELECT id, confidence FROM patterns WHERE name = $1 AND user_id = $2 AND is_anti = $3`,
          [name, userId, anti]
        );
        if (check.rows.length > 0) {
          const row = check.rows[0];
          await pgQuery(
            `UPDATE patterns SET confidence = confidence + 1, description = $3, example = $4, updated_at = NOW()
             WHERE id = $1 AND user_id = $2`,
            [row.id, userId, description, example || null]
          );
          confidence = row.confidence + 1;
        } else {
          await pgQuery(
            `INSERT INTO patterns (user_id, name, description, example, is_anti, confidence)
             VALUES ($1, $2, $3, $4, $5, 1)`,
            [userId, name, description, example || null, anti]
          );
        }
      }
    }
  } catch (err) {
    process.stderr.write(`[track_pattern] PG error: ${err.message}\n`);
  }

  const icon = anti ? "warn" : "ok";
  const confStr = confidence > 1 ? ` (confidence: ${confidence})` : "";
  logActivity(icon, "track_pattern", `${anti ? "anti-pattern" : "pattern"}: ${name}${confStr}`);
  return `VantaBrain ${anti ? "anti-pattern" : "pattern"} tracked: "${name}" → ${file}${confStr}`;
}

export async function tool_update_kernel({ section, content }) {
  const file = `_kernel/${section}.md`;
  const existing = readNoteSync(file);
  if (!existing) return `VantaBrain: kernel file not found: ${file}`;
  const fmEnd = existing.indexOf("\n---\n", 4);
  const fm = fmEnd !== -1 ? existing.slice(0, fmEnd + 5) : "";
  await writeNote(file, updateFrontmatterTimestamp(fm || existing) + "\n" + content);
  logActivity("update", "update_kernel", `section: ${section}`);
  return `VantaBrain kernel updated: _kernel/${section}.md`;
}

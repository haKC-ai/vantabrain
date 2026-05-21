/**
 * Vault lint — read-only health check inspired by Karpathy's LLM Wiki Pattern
 * and asakin/llm-context-base. Surfaces decay before it accumulates: stale
 * notes, orphans with no inbound wikilinks, near-duplicate slugs, stub notes,
 * and notes missing frontmatter.
 *
 * Pure read-only. Never edits, deletes, or moves anything — just reports.
 */
import fs from "node:fs";
import { allNotes, safePath } from "./vault.js";
import { logActivity } from "./activity.js";

// The wiki layer — the only directories lint actually cares about. Codebase
// files like _claude/, bin/, mcp/, vscode/, docs/, tasks/ are not wiki
// content and would generate noise findings if scanned.
const WIKI_DIRS = new Set(["projects", "learnings", "errors", "synthesis"]);

// Within the wiki layer, certain dirs intentionally violate rules:
//   - sessions/ are dated logs: never updated, never linked-to, near-duplicate
//     filenames are expected. Sessions are NOT in WIKI_DIRS for that reason.
//   - errors/ pages may be one-off and orphan, but stale errors are still
//     interesting, so we include them.
const SKIP_STALE = new Set();
const SKIP_ORPHAN = new Set();
const SKIP_DUP = new Set();

const DAY_MS = 24 * 60 * 60 * 1000;

function topDir(rel) {
  return rel.split("/")[0];
}

function slugOf(rel) {
  const base = rel.split("/").pop() || rel;
  return base.replace(/\.md$/, "");
}

/**
 * Parse the YAML-ish frontmatter block for the `updated:` field. Returns the
 * timestamp as a Date, or null if absent / unparseable.
 */
function parseUpdated(content) {
  if (!content.startsWith("---")) return null;
  const end = content.indexOf("\n---\n", 4);
  if (end === -1) return null;
  const block = content.slice(4, end);
  const m = block.match(/^updated:\s*(.+)$/m);
  if (!m) return null;
  const raw = m[1].trim().replace(/^["']|["']$/g, "");
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Strip frontmatter and return the body length in characters.
 */
function bodyLength(content) {
  if (content.startsWith("---")) {
    const end = content.indexOf("\n---\n", 4);
    if (end !== -1) return content.slice(end + 5).trim().length;
  }
  return content.trim().length;
}

/**
 * Tokenize a slug for Jaccard similarity. Splits on dash, underscore, and
 * camelCase boundaries; lowercases; drops short noise tokens.
 */
function slugTokens(slug) {
  const parts = slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[-_\s]+/)
    .map((t) => t.toLowerCase())
    .filter((t) => t.length >= 2);
  return new Set(parts);
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Build the set of every wikilink target referenced anywhere in the vault.
 * Catches both bare [[slug]] and [[slug|alias]] forms.
 */
function collectLinkTargets(notes) {
  const targets = new Set();
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  for (const rel of notes) {
    const content = fs.readFileSync(safePath(rel), "utf8");
    let m;
    while ((m = re.exec(content)) !== null) {
      targets.add(m[1].trim());
    }
  }
  return targets;
}

/**
 * Run the full lint pass.
 *
 * @param {object} opts
 * @param {number} [opts.stale_days=60]      - flag notes whose `updated:` is older than this
 * @param {number} [opts.dup_threshold=0.65] - jaccard cutoff for near-duplicate slugs
 * @param {number} [opts.stub_chars=80]      - flag notes whose body is shorter than this
 * @param {number} [opts.max_per_category=10] - cap on items shown per finding
 */
export function tool_vault_lint({
  stale_days = 60,
  dup_threshold = 0.65,
  stub_chars = 80,
  max_per_category = 10,
} = {}) {
  const notes = allNotes();
  const now = Date.now();

  const stale = [];
  const stub = [];
  const noFm = [];
  const slugs = []; // [{rel, slug, tokens}]

  // Restrict the lint scope to the wiki layer. Codebase / config / journal
  // files outside WIKI_DIRS are intentionally ignored.
  const wikiNotes = notes.filter((rel) => WIKI_DIRS.has(topDir(rel)));

  for (const rel of wikiNotes) {
    const full = safePath(rel);
    let content;
    try {
      content = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const dir = topDir(rel);

    // missing frontmatter
    if (!content.startsWith("---")) {
      noFm.push(rel);
    }

    // stale
    if (!SKIP_STALE.has(dir)) {
      const updated = parseUpdated(content);
      if (updated) {
        const ageDays = Math.floor((now - updated.getTime()) / DAY_MS);
        if (ageDays > stale_days) stale.push({ rel, ageDays });
      }
    }

    // stub
    if (bodyLength(content) < stub_chars) {
      stub.push(rel);
    }

    // collect slug for duplicate scan
    if (!SKIP_DUP.has(dir)) {
      const slug = slugOf(rel);
      slugs.push({ rel, slug, tokens: slugTokens(slug) });
    }
  }

  // Orphans: wiki notes whose slug is never linked from anywhere in the
  // ENTIRE vault (so a session log linking to a project page still counts).
  const linkTargets = collectLinkTargets(notes);
  const orphans = [];
  for (const rel of wikiNotes) {
    const dir = topDir(rel);
    if (SKIP_ORPHAN.has(dir)) continue;
    const slug = slugOf(rel);
    if (!linkTargets.has(slug)) orphans.push(rel);
  }

  // Near-duplicates: pairwise Jaccard above threshold. O(n²) is fine at vault
  // scale (hundreds of notes ≈ tens of thousands of comparisons).
  const dups = [];
  for (let i = 0; i < slugs.length; i++) {
    for (let j = i + 1; j < slugs.length; j++) {
      const sim = jaccard(slugs[i].tokens, slugs[j].tokens);
      if (sim >= dup_threshold) {
        dups.push({ a: slugs[i].rel, b: slugs[j].rel, sim });
      }
    }
  }
  dups.sort((x, y) => y.sim - x.sim);

  stale.sort((a, b) => b.ageDays - a.ageDays);

  const totalFindings =
    stale.length + orphans.length + dups.length + stub.length + noFm.length;

  logActivity(
    "lint",
    "vault_lint",
    `${totalFindings} findings (stale=${stale.length} orphan=${orphans.length} dup=${dups.length} stub=${stub.length} no-fm=${noFm.length})`
  );

  // ── format output ──────────────────────────────────────────────────────────
  const out = [];
  out.push("VantaBrain Lint");
  out.push("═".repeat(50));
  out.push(
    `Scope: wiki layer (${[...WIKI_DIRS].join(", ")}) — ${wikiNotes.length} of ${notes.length} notes`
  );
  out.push(
    `${totalFindings} finding${totalFindings === 1 ? "" : "s"}`
  );
  out.push(
    `Thresholds: stale>${stale_days}d · dup≥${dup_threshold} · stub<${stub_chars} chars`
  );
  out.push("");

  function section(title, count, render) {
    out.push(`${title} (${count})`);
    if (count === 0) {
      out.push("  none");
    } else {
      render();
      if (count > max_per_category) {
        out.push(`  … ${count - max_per_category} more`);
      }
    }
    out.push("");
  }

  section("Stale notes", stale.length, () => {
    for (const { rel, ageDays } of stale.slice(0, max_per_category)) {
      out.push(`  ${ageDays}d  ${rel}`);
    }
  });

  section("Orphan notes (no inbound wikilinks)", orphans.length, () => {
    for (const rel of orphans.slice(0, max_per_category)) {
      out.push(`  ${rel}`);
    }
  });

  section("Near-duplicate slugs", dups.length, () => {
    for (const { a, b, sim } of dups.slice(0, max_per_category)) {
      out.push(`  ${sim.toFixed(2)}  ${a}`);
      out.push(`        ${b}`);
    }
  });

  section("Stub notes", stub.length, () => {
    for (const rel of stub.slice(0, max_per_category)) {
      out.push(`  ${rel}`);
    }
  });

  section("Missing frontmatter", noFm.length, () => {
    for (const rel of noFm.slice(0, max_per_category)) {
      out.push(`  ${rel}`);
    }
  });

  if (totalFindings === 0) {
    out.push("Vault is clean.");
  } else {
    out.push("Lint is read-only. Fix manually or via remember/learn/link_notes.");
  }

  return out.join("\n");
}

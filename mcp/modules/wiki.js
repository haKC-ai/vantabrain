/**
 * Wiki-pattern operations — index, ingest, synthesize.
 *
 * Implements the three operations Karpathy describes for the LLM Wiki Pattern
 * (https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) on top
 * of vantabrain's existing vault primitives:
 *
 *   - vault_index      Generate a content catalog (index.md) at vault root.
 *                      Run after major writes; read at session start.
 *   - vault_ingest     Impact analysis: given a topic+summary, find every
 *                      project/learning that references it. Returns a punch
 *                      list — the LLM then calls `remember` to update each.
 *   - vault_synthesize File a recall result back as a durable note in
 *                      synthesis/. Implements "good answers compound."
 */
import fs from "node:fs";
import {
  allNotes,
  safePath,
  noteSlug,
  writeNoteContent,
  searchVault,
} from "./vault.js";
import { logActivity } from "./activity.js";

const INDEX_PATH = "index.md";
const SYNTHESIS_DIR = "synthesis";

// Directories that get cataloged in index.md, in display order.
const INDEX_DIRS = ["projects", "learnings", "errors", "synthesis"];

// ── helpers ──────────────────────────────────────────────────────────────────

function stripFrontmatter(content) {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---\n", 4);
  return end === -1 ? content : content.slice(end + 5);
}

/**
 * Extract a one-line summary from a note. Prefers an explicit `summary:`
 * frontmatter field; otherwise scans the body for the first prose line,
 * skipping headings, code fences, and metadata-style key/value bullets.
 */
function summaryOf(content) {
  if (content.startsWith("---")) {
    const end = content.indexOf("\n---\n", 4);
    if (end !== -1) {
      const block = content.slice(4, end);
      const m = block.match(/^summary:\s*(.+)$/im);
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  const body = stripFrontmatter(content);
  let inFence = false;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (line.startsWith("#")) continue;
    // Skip metadata-style lines: "- **Key**: value" or "**Key**: value"
    // or bare "Key: value" — these aren't summaries.
    if (/^-?\s*\*\*[^*]+\*\*\s*:/.test(line)) continue;
    if (/^[A-Z][\w\s]{0,20}:\s/.test(line)) continue;
    // Strip bullet/quote markers and return
    return line.replace(/^[-*>]\s+/, "").slice(0, 140);
  }
  return "";
}

function topDir(rel) {
  return rel.split("/")[0];
}

// ── vault_index ──────────────────────────────────────────────────────────────

/**
 * Walk the vault, group notes under INDEX_DIRS, and write index.md as a
 * Karpathy-style content catalog. Read-mostly: only writes index.md itself.
 *
 * Calling this is cheap (one pass over the vault) so it can be run on every
 * session start without worry.
 */
export async function tool_vault_index() {
  const notes = allNotes();

  const buckets = new Map();
  for (const dir of INDEX_DIRS) buckets.set(dir, []);

  for (const rel of notes) {
    const dir = topDir(rel);
    if (!buckets.has(dir)) continue;
    if (rel === INDEX_PATH) continue;
    let content = "";
    try {
      content = fs.readFileSync(safePath(rel), "utf8");
    } catch {
      continue;
    }
    buckets.get(dir).push({
      rel,
      slug: noteSlug(rel),
      summary: summaryOf(content),
    });
  }

  // Sort each bucket alphabetically by slug for stable output.
  for (const arr of buckets.values()) {
    arr.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  // Frontmatter is added by writeNoteContent — body only here.
  const lines = [];
  lines.push("# VantaBrain Index");
  lines.push("");
  lines.push(
    "Auto-generated catalog of the wiki layer. Read this after `get_kernel`"
  );
  lines.push(
    "to know what already exists before writing. Refresh with `vault_index`."
  );
  lines.push("");

  let total = 0;
  for (const dir of INDEX_DIRS) {
    const items = buckets.get(dir);
    if (!items || items.length === 0) continue;
    total += items.length;
    lines.push(`## ${dir} (${items.length})`);
    lines.push("");
    for (const { slug, summary } of items) {
      const tail = summary ? ` — ${summary}` : "";
      lines.push(`- [[${slug}]]${tail}`);
    }
    lines.push("");
  }

  if (total === 0) {
    lines.push("_Vault is empty._");
  }

  const body = lines.join("\n");
  await writeNoteContent({
    path: INDEX_PATH,
    content: body,
    tags: ["index"],
    wikilink: false,
  });

  logActivity("index", "vault_index", `${total} notes cataloged`);
  return `VantaBrain index regenerated: ${INDEX_PATH} (${total} notes)`;
}

// ── vault_ingest ─────────────────────────────────────────────────────────────

/**
 * Impact analysis for a new fact, source, or learning. Searches the wiki
 * layer (projects/, learnings/, errors/, synthesis/) for pages that already
 * mention the topic and returns them as a punch list.
 *
 * This tool never writes — it surfaces work for the LLM to do via
 * `remember`. Distinct from `recall` in that it's structured for "what
 * pages does this affect?" rather than "what do we know about X?".
 *
 * @param {object}   opts
 * @param {string}   opts.topic    short topic name (used as the search query)
 * @param {string}   [opts.summary] one-line summary of the new info (echoed back)
 * @param {number}   [opts.max=12]
 */
export async function tool_vault_ingest({ topic, summary = "", max = 12 }) {
  if (!topic || typeof topic !== "string") {
    return "VantaBrain ingest: topic is required.";
  }

  const results = await searchVault(topic, max * 2);

  // Bucket by directory; the wiki layer is what matters for ingest.
  const wikiDirs = new Set(["projects", "learnings", "errors", "synthesis"]);
  const wiki = [];
  const other = [];
  for (const r of results) {
    const dir = topDir(r.rel);
    (wikiDirs.has(dir) ? wiki : other).push(r);
  }

  const top = wiki.slice(0, max);

  logActivity(
    "ingest",
    "vault_ingest",
    `topic="${topic}" → ${wiki.length} wiki / ${other.length} other`
  );

  const out = [];
  out.push(`VantaBrain ingest: "${topic}"`);
  if (summary) out.push(`Summary: ${summary}`);
  out.push("─".repeat(60));
  out.push("");

  if (top.length === 0) {
    out.push("No existing wiki pages reference this topic.");
    out.push("");
    out.push("Suggested next step:");
    out.push(`  remember path=learnings/${slugify(topic)}.md  (new page)`);
    if (other.length) {
      out.push("");
      out.push(`(${other.length} matches in non-wiki dirs ignored)`);
    }
    return out.join("\n");
  }

  out.push(`Affected wiki pages (${top.length}):`);
  out.push("");
  for (const r of top) {
    out.push(`  ${r.rel}`);
    const snippet = (r.snippet || "")
      .split("\n")
      .slice(0, 3)
      .map((l) => `      ${l}`)
      .join("\n");
    if (snippet) out.push(snippet);
    out.push("");
  }

  out.push("Suggested next steps:");
  out.push("  1. Read each affected page (`read_note`).");
  out.push("  2. For each page where the new info changes something, call");
  out.push("     `remember` with the merged content.");
  out.push("  3. If no existing page is the right home, create a new one.");
  out.push("  4. Run `vault_index` once you're done.");

  return out.join("\n");
}

function slugify(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ── vault_synthesize ─────────────────────────────────────────────────────────

/**
 * File a synthesized answer back into the vault as a durable note. This is
 * the "queries compound" operation from the wiki pattern: when an LLM
 * recall produces a useful synthesis, it should not evaporate into chat
 * history.
 *
 * Writes to synthesis/<slug>.md with frontmatter linking back to source
 * notes. If a synthesis with the same slug already exists, the body is
 * replaced (the LLM is responsible for merging if it wants append-style).
 *
 * @param {object}   opts
 * @param {string}   opts.topic    becomes the slug and # H1
 * @param {string}   opts.content  the synthesized markdown body
 * @param {string[]} [opts.sources] vault-relative paths the synthesis draws from
 * @param {string[]} [opts.tags]
 */
export async function tool_vault_synthesize({
  topic,
  content,
  sources = [],
  tags = [],
}) {
  if (!topic || typeof topic !== "string") {
    return "VantaBrain synthesize: topic is required.";
  }
  if (!content || typeof content !== "string") {
    return "VantaBrain synthesize: content is required.";
  }

  const slug = slugify(topic);
  const notePath = `${SYNTHESIS_DIR}/${slug}.md`;

  const sourceLines = sources.length
    ? "\n## Sources\n" +
      sources.map((s) => `- [[${noteSlug(s)}]]`).join("\n") +
      "\n"
    : "";

  const body = `# ${topic}\n\n${content.trim()}\n${sourceLines}`;

  const { isNew } = await writeNoteContent({
    path: notePath,
    content: body,
    tags: ["synthesis", ...tags],
    wikilink: true,
  });

  logActivity(
    "synthesis",
    "vault_synthesize",
    `${isNew ? "new" : "updated"}: ${slug} (${sources.length} sources)`
  );

  return `VantaBrain synthesis ${isNew ? "saved" : "updated"}: ${notePath}`;
}

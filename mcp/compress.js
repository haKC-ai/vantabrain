/**
 * Deterministic caveman compression for natural language text.
 * Strips filler, articles, hedging while preserving technical tokens.
 *
 * Architecture:
 *   1. Tokenize input into PROTECTED spans (code blocks, inline code,
 *      URLs, paths, CVEs, hashes, CLI flags, env vars, versions, error
 *      strings) and UNPROTECTED spans (natural language).
 *   2. Apply transforms only to unprotected spans.
 *   3. Reassemble.
 *
 * No LLM calls — pure regex/rule-based.
 *
 * @module compress
 */

// ── Protection patterns ─────────────────────────────────────────────────────
// Order matters: fenced code blocks first, then inline code, then the rest.
// Each pattern MUST capture the full protected span.

const PROTECTED_PATTERNS = [
  // Fenced code blocks (``` ... ```) — greedy across lines
  /```[\s\S]*?```/g,

  // Inline code (`...`) — non-greedy, single line
  /`[^`\n]+`/g,

  // URLs (http, https, ftp)
  /(?:https?|ftp):\/\/[^\s)>\]]+/g,

  // File paths: /abs, ./rel, ~/home, or word.ext patterns
  // Must start with /, ./, ~/ OR be a word containing a common extension
  /(?:~\/|\.\/|\/)[^\s,;:!?)>\]]+/g,

  // CVE IDs
  /CVE-\d{4}-\d{4,}/g,

  // Environment variables: $VAR, ${VAR}, or KEY=value assignments
  /\$\{[A-Z_][A-Z0-9_]*\}|\$[A-Z_][A-Z0-9_]*/g,
  /\b[A-Z_][A-Z0-9_]*=[^\s]+/g,

  // CLI flags: --long-flag or -f (but not bare hyphens or negative numbers)
  /(?<=\s|^)--?[a-zA-Z][a-zA-Z0-9-]*/gm,

  // Version numbers: v1.2.3 or 1.2.3 (with at least major.minor)
  /\bv?\d+\.\d+(?:\.\d+)*/g,

  // Commit hashes: 7+ hex chars at word boundary (not part of a longer word)
  /\b[0-9a-f]{7,40}\b/g,

  // Error strings in quotes (double or single)
  /"[^"]*(?:error|Error|ERROR|fail|Fail|FAIL|exception|Exception|EXCEPTION|denied|DENIED|refused|timeout|TIMEOUT)[^"]*"/gi,
  /'[^']*(?:error|Error|ERROR|fail|Fail|FAIL|exception|Exception|EXCEPTION|denied|DENIED|refused|timeout|TIMEOUT)[^']*'/gi,
];

// ── Transform definitions ───────────────────────────────────────────────────

// Articles — word-boundary-aware, case-insensitive
const ARTICLES = /\b(?:a|an|the)\b/gi;

// Fillers — word-boundary-aware, case-insensitive
const FILLERS = /\b(?:just|really|basically|actually|simply|essentially|generally|certainly|sure)\b/gi;

// Filler phrases — case-insensitive
const FILLER_PHRASES = [
  /\bof course\b/gi,
  /\bhappy to\b/gi,
  /\bI'?d recommend\b/gi,
];

// Hedging phrases — case-insensitive
const HEDGING = [
  /\bit might be worth\b/gi,
  /\byou could consider\b/gi,
  /\bit would be good to\b/gi,
  /\byou should always\b/gi,
];

// Multi-word replacements: [pattern, replacement]
const MULTI_WORD = [
  [/\bin order to\b/gi, "to"],
  [/\bmake sure to\b/gi, "ensure"],
  [/\bthe reason is because\b/gi, "because"],
  [/\bas well as\b/gi, "and"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bat this point in time\b/gi, "now"],
  [/\bin the event that\b/gi, "if"],
];

// Tech term abbreviations: [pattern, replacement]
const TECH_ABBREVS = [
  [/\bdependencies\b/gi, "deps"],
  [/\bdependency\b/gi, "dep"],
  [/\bauthentication\b/gi, "auth"],
  [/\bconfiguration\b/gi, "config"],
  [/\bimplementation\b/gi, "impl"],
  [/\binfrastructure\b/gi, "infra"],
  [/\bmiddleware\b/gi, "MW"],
  [/\bapplication\b/gi, "app"],
  [/\benvironment\b/gi, "env"],
  [/\bdevelopment\b/gi, "dev"],
  [/\bproduction\b/gi, "prod"],
  [/\brepository\b/gi, "repo"],
  [/\bdatabase\b/gi, "DB"],
  [/\bfunction\b/gi, "fn"],
  [/\brequest\b/gi, "req"],
  [/\bresponse\b/gi, "res"],
];

// Meta-prose — case-insensitive
const META_PROSE = [
  /\bas shown above\b/gi,
  /\bas mentioned earlier\b/gi,
  /\bhere'?s what we did\b/gi,
  /\bthe following\b/gi,
  /\bas you can see\b/gi,
];

// ── Tokenizer ───────────────────────────────────────────────────────────────

/**
 * Split text into alternating [unprotected, protected, unprotected, ...] spans.
 * Returns an array of { text, protected } objects.
 *
 * @param {string} text
 * @returns {Array<{text: string, isProtected: boolean}>}
 */
function tokenize(text) {
  // Collect all protected ranges as [start, end] pairs.
  const ranges = [];

  for (const pattern of PROTECTED_PATTERNS) {
    // Reset lastIndex for global patterns
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      ranges.push([m.index, m.index + m[0].length]);
    }
  }

  if (ranges.length === 0) {
    return [{ text, isProtected: false }];
  }

  // Sort by start, then by longest match first for same start.
  ranges.sort((a, b) => a[0] - b[0] || (b[1] - b[0]) - (a[1] - a[0]));

  // Merge overlapping ranges.
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    if (ranges[i][0] <= last[1]) {
      last[1] = Math.max(last[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }

  // Build span array.
  const spans = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (cursor < start) {
      spans.push({ text: text.slice(cursor, start), isProtected: false });
    }
    spans.push({ text: text.slice(start, end), isProtected: true });
    cursor = end;
  }
  if (cursor < text.length) {
    spans.push({ text: text.slice(cursor), isProtected: false });
  }

  return spans;
}

// ── Transform engine ────────────────────────────────────────────────────────

/**
 * Apply all transforms to an unprotected text span.
 * @param {string} text
 * @returns {string}
 */
function transformSpan(text) {
  let s = text;

  // 1. Multi-word replacements (before stripping articles, since some contain "the")
  for (const [pattern, replacement] of MULTI_WORD) {
    s = s.replace(pattern, replacement);
  }

  // 2. Hedging
  for (const pattern of HEDGING) {
    s = s.replace(pattern, "");
  }

  // 3. Meta-prose
  for (const pattern of META_PROSE) {
    s = s.replace(pattern, "");
  }

  // 4. Filler phrases (multi-word)
  for (const pattern of FILLER_PHRASES) {
    s = s.replace(pattern, "");
  }

  // 5. Single-word fillers
  s = s.replace(FILLERS, "");

  // 6. Articles
  s = s.replace(ARTICLES, "");

  // 7. Tech abbreviations
  for (const [pattern, replacement] of TECH_ABBREVS) {
    s = s.replace(pattern, replacement);
  }

  // 8. Collapse whitespace: multiple spaces -> single, trim each line
  s = s.replace(/[ \t]{2,}/g, " ");
  s = s
    .split("\n")
    .map((line) => line.trim())
    .join("\n");

  return s;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Deterministic caveman compression for natural language text.
 * Strips filler, articles, hedging while preserving technical tokens.
 *
 * @param {string} text - Input text
 * @returns {string} - Compressed text
 */
export function compress(text) {
  if (!text || typeof text !== "string") return text || "";

  const spans = tokenize(text);
  const transformed = spans.map((span) =>
    span.isProtected ? span.text : transformSpan(span.text)
  );

  // Reassemble with boundary-aware spacing: when a transform stripped all
  // content from an unprotected span that originally contained whitespace,
  // preserve a single space so protected spans don't collide.
  let result = "";
  for (let i = 0; i < transformed.length; i++) {
    const chunk = transformed[i];
    const orig = spans[i];

    if (chunk.length === 0 && !orig.isProtected && orig.text.length > 0) {
      // Transform consumed everything. If original had whitespace, keep one space
      // to prevent adjacent protected spans from merging.
      if (/\s/.test(orig.text) && i > 0 && i < transformed.length - 1) {
        result += " ";
      }
      continue;
    }

    // For non-empty unprotected spans that border protected spans,
    // ensure we preserve boundary whitespace that the original had.
    if (i > 0 && result.length > 0 && !/\s$/.test(result) && !/^\s/.test(chunk)) {
      // Check if original text had whitespace at this boundary
      const prevOrig = spans[i - 1];
      const hadTrailingSpace = /\s$/.test(prevOrig.text);
      const hadLeadingSpace = /^\s/.test(orig.text);
      if (hadTrailingSpace || hadLeadingSpace) {
        result += " ";
      }
    }
    result += chunk;
  }

  // Final whitespace cleanup: collapse multiple blank lines to one
  return result.replace(/\n{3,}/g, "\n\n").trim();
}

// Also export internals for testing
export { tokenize, transformSpan };

// CJS-compat default export
export default compress;

/**
 * compress.js — unit, protection, and integration tests.
 *
 * Run: node --test compress.test.js
 * Or:  npm test (from mcp/)
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { compress, tokenize, transformSpan } from "./compress.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// ═══════════════════════════════════════════════════════════════════════════
// Unit tests — each transform rule
// ═══════════════════════════════════════════════════════════════════════════

describe("articles", () => {
  test("strips a/an/the with word boundaries", () => {
    assert.equal(compress("the dog ate a bone"), "dog ate bone");
  });

  test("preserves 'the' inside words", () => {
    assert.equal(compress("theorem"), "theorem");
  });

  test("case-insensitive", () => {
    assert.equal(compress("The An A"), "");
  });
});

describe("fillers", () => {
  test("strips single-word fillers", () => {
    const input = "just run basically the command actually";
    const result = compress(input);
    assert.ok(!result.includes("just"), `"just" survived: ${result}`);
    assert.ok(!result.includes("basically"), `"basically" survived: ${result}`);
    assert.ok(!result.includes("actually"), `"actually" survived: ${result}`);
    assert.ok(result.includes("run"), `"run" missing: ${result}`);
    assert.ok(result.includes("command"), `"command" missing: ${result}`);
  });

  test("strips filler phrases", () => {
    const input = "I'd recommend you try this of course";
    const result = compress(input);
    assert.ok(!result.includes("I'd recommend"), `"I'd recommend" survived: ${result}`);
    assert.ok(!result.includes("of course"), `"of course" survived: ${result}`);
  });
});

describe("hedging", () => {
  test("strips hedging phrases", () => {
    const tests = [
      "it might be worth checking",
      "you could consider using",
      "it would be good to test",
      "you should always verify",
    ];
    for (const input of tests) {
      const result = compress(input);
      assert.ok(result.length < input.length, `hedging not stripped from: "${input}" → "${result}"`);
    }
  });
});

describe("multi-word replacements", () => {
  test("in order to → to", () => {
    assert.ok(compress("in order to run").includes("to run"));
    assert.ok(!compress("in order to run").includes("in order to"));
  });

  test("make sure to → ensure", () => {
    assert.ok(compress("make sure to check").includes("ensure"));
  });

  test("the reason is because → because", () => {
    const r = compress("the reason is because it failed");
    assert.ok(r.includes("because"));
    assert.ok(!r.includes("the reason is because"));
  });

  test("as well as → and", () => {
    const r = compress("Python as well as JavaScript");
    assert.ok(r.includes("and"));
    assert.ok(!r.includes("as well as"));
  });

  test("due to the fact that → because", () => {
    const r = compress("due to the fact that it crashed");
    assert.ok(r.includes("because"));
    assert.ok(!r.includes("due to the fact that"));
  });

  test("at this point in time → now", () => {
    const r = compress("at this point in time we deploy");
    assert.ok(r.includes("now"));
  });

  test("in the event that → if", () => {
    const r = compress("in the event that it fails");
    assert.ok(r.includes("if"));
  });
});

describe("tech abbreviations", () => {
  const cases = [
    ["database", "DB"],
    ["authentication", "auth"],
    ["configuration", "config"],
    ["request", "req"],
    ["response", "res"],
    ["function", "fn"],
    ["implementation", "impl"],
    ["repository", "repo"],
    ["application", "app"],
    ["environment", "env"],
    ["development", "dev"],
    ["production", "prod"],
    ["dependency", "dep"],
    ["dependencies", "deps"],
    ["middleware", "MW"],
    ["infrastructure", "infra"],
  ];

  for (const [full, abbrev] of cases) {
    test(`${full} → ${abbrev}`, () => {
      // Wrap in a sentence to test word boundaries
      const input = `the ${full} is ready`;
      const result = compress(input);
      assert.ok(result.includes(abbrev), `Expected "${abbrev}" in: "${result}"`);
    });
  }
});

describe("meta-prose", () => {
  test("strips meta-prose phrases", () => {
    const phrases = [
      "as shown above",
      "as mentioned earlier",
      "here's what we did",
      "the following",
      "as you can see",
    ];
    for (const phrase of phrases) {
      const input = `${phrase} the code works`;
      const result = compress(input);
      assert.ok(!result.toLowerCase().includes(phrase.toLowerCase()),
        `"${phrase}" survived in: "${result}"`);
    }
  });
});

describe("whitespace collapse", () => {
  test("collapses multiple spaces", () => {
    assert.equal(compress("hello    world"), "hello world");
  });

  test("trims lines", () => {
    assert.equal(compress("  hello  \n  world  "), "hello\nworld");
  });

  test("collapses triple+ blank lines to double", () => {
    assert.equal(compress("hello\n\n\n\nworld"), "hello\n\nworld");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Protection tests — technical content must survive unchanged
// ═══════════════════════════════════════════════════════════════════════════

describe("protection: code blocks", () => {
  test("fenced code blocks survive", () => {
    const code = '```javascript\nconst the = "a just basically";\nfunction test() {}\n```';
    const input = `Here is the code:\n${code}\nThat was the code.`;
    const result = compress(input);
    assert.ok(result.includes(code), `Code block mangled:\n${result}`);
  });

  test("inline code survives", () => {
    const input = "Run `the function basically` to test";
    const result = compress(input);
    assert.ok(result.includes("`the function basically`"), `Inline code mangled: ${result}`);
  });
});

describe("protection: URLs", () => {
  test("https URLs survive", () => {
    const url = "https://example.com/org/repo/issues/42";
    const input = `Check the URL ${url} for details`;
    const result = compress(input);
    assert.ok(result.includes(url), `URL mangled: ${result}`);
  });

  test("http URLs survive", () => {
    const url = "http://localhost:3100";
    const input = `Service runs at ${url}`;
    const result = compress(input);
    assert.ok(result.includes(url), `URL mangled: ${result}`);
  });
});

describe("protection: file paths", () => {
  test("absolute paths survive", () => {
    const path = "$HOME/VantaBrain/mcp/server.js";
    const input = `Edit the file ${path} to fix it`;
    const result = compress(input);
    assert.ok(result.includes(path), `Path mangled: ${result}`);
  });

  test("relative paths survive", () => {
    const path = "./modules/vault.js";
    const input = `The module at ${path} handles it`;
    const result = compress(input);
    assert.ok(result.includes(path), `Path mangled: ${result}`);
  });

  test("home-relative paths survive", () => {
    const path = "~/VantaBrain/mcp/server.js";
    const input = `Check ${path} for the config`;
    const result = compress(input);
    assert.ok(result.includes(path), `Path mangled: ${result}`);
  });
});

describe("protection: CVE IDs", () => {
  test("CVE IDs survive", () => {
    const cve = "CVE-2024-12345";
    const input = `Vulnerable to ${cve} in the database`;
    const result = compress(input);
    assert.ok(result.includes(cve), `CVE mangled: ${result}`);
  });
});

describe("protection: commit hashes", () => {
  test("7-char commit hashes survive", () => {
    const hash = "b07c282";
    const input = `Fixed in commit ${hash}`;
    const result = compress(input);
    assert.ok(result.includes(hash), `Hash mangled: ${result}`);
  });

  test("full SHA hashes survive", () => {
    const hash = "abc1234567890def1234567890abcdef12345678";
    const input = `Full SHA: ${hash}`;
    const result = compress(input);
    assert.ok(result.includes(hash), `Hash mangled: ${result}`);
  });
});

describe("protection: CLI flags", () => {
  test("long flags survive", () => {
    const input = "Use --no-verify to skip the check";
    const result = compress(input);
    assert.ok(result.includes("--no-verify"), `Flag mangled: ${result}`);
  });

  test("short flags survive", () => {
    const input = "Pass -f to force the operation";
    const result = compress(input);
    assert.ok(result.includes("-f"), `Flag mangled: ${result}`);
  });
});

describe("protection: environment variables", () => {
  test("$VAR survives", () => {
    const input = "Set $BRAIN_DB_URL to the connection string";
    const result = compress(input);
    assert.ok(result.includes("$BRAIN_DB_URL"), `Env var mangled: ${result}`);
  });

  test("${VAR} survives", () => {
    const input = "Use ${BRAIN_VAULT} for the path";
    const result = compress(input);
    assert.ok(result.includes("${BRAIN_VAULT}"), `Env var mangled: ${result}`);
  });
});

describe("protection: version numbers", () => {
  test("v-prefixed versions survive", () => {
    const input = "Updated to v3.0.0 of the package";
    const result = compress(input);
    assert.ok(result.includes("v3.0.0"), `Version mangled: ${result}`);
  });

  test("bare versions survive", () => {
    const input = "Uses pg 8.13.1 for database";
    const result = compress(input);
    assert.ok(result.includes("8.13.1"), `Version mangled: ${result}`);
  });
});

describe("protection: error strings", () => {
  test("quoted error strings survive", () => {
    const errStr = '"EACCES: permission denied, open /etc/fstab"';
    const input = `Got error ${errStr} when writing`;
    const result = compress(input);
    assert.ok(result.includes(errStr), `Error string mangled: ${result}`);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════════════════════

describe("edge cases", () => {
  test("empty string", () => {
    assert.equal(compress(""), "");
  });

  test("null input", () => {
    assert.equal(compress(null), "");
  });

  test("undefined input", () => {
    assert.equal(compress(undefined), "");
  });

  test("only protected content", () => {
    const input = "`code only`";
    assert.equal(compress(input), "`code only`");
  });

  test("mixed protection: code + prose + path", () => {
    const input = "The function `authenticateUser()` reads /etc/passwd and basically just works";
    const result = compress(input);
    assert.ok(result.includes("`authenticateUser()`"), "inline code mangled");
    assert.ok(result.includes("/etc/passwd"), "path mangled");
    assert.ok(!result.includes("basically"), "filler survived");
    assert.ok(!result.includes("just"), "filler survived");
  });

  test("combined transforms stack", () => {
    const input = "In order to make sure to configure the authentication of the database";
    const result = compress(input);
    // "in order to" → "to", "make sure to" → "ensure", articles stripped,
    // "authentication" → "auth", "database" → "DB"
    assert.ok(result.includes("to"), "multi-word failed");
    assert.ok(result.includes("ensure"), "multi-word failed");
    assert.ok(result.includes("auth"), "abbreviation failed");
    assert.ok(result.includes("DB"), "abbreviation failed");
    assert.ok(!result.includes("In order to"), "multi-word survived");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Integration tests — real session data
// ═══════════════════════════════════════════════════════════════════════════

describe("integration: real session data", () => {
  const SESSION_DIR = join(import.meta.dirname || new URL(".", import.meta.url).pathname, "..", "sessions");

  // Read up to 10 most recent session files
  let sessionFiles;
  try {
    sessionFiles = readdirSync(SESSION_DIR)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse()
      .slice(0, 10);
  } catch {
    sessionFiles = [];
  }

  if (sessionFiles.length === 0) {
    test("skip: no session files found", () => {
      assert.ok(true, "No session files in vault — skipping integration tests");
    });
  }

  /** Extract all technical tokens we expect to survive compression */
  function extractTechnicalTokens(text) {
    const tokens = [];

    // Fenced code blocks
    for (const m of text.matchAll(/```[\s\S]*?```/g)) tokens.push(m[0]);
    // Inline code
    for (const m of text.matchAll(/`[^`\n]+`/g)) tokens.push(m[0]);
    // URLs
    for (const m of text.matchAll(/(?:https?|ftp):\/\/[^\s)>\]]+/g)) tokens.push(m[0]);
    // File paths
    for (const m of text.matchAll(/(?:~\/|\.\/|\/)[^\s,;:!?)>\]]+/g)) tokens.push(m[0]);
    // CVE IDs
    for (const m of text.matchAll(/CVE-\d{4}-\d{4,}/g)) tokens.push(m[0]);
    // Environment variables
    for (const m of text.matchAll(/\$\{[A-Z_][A-Z0-9_]*\}|\$[A-Z_][A-Z0-9_]*/g)) tokens.push(m[0]);
    // Version numbers
    for (const m of text.matchAll(/\bv?\d+\.\d+(?:\.\d+)*/g)) tokens.push(m[0]);

    return tokens;
  }

  const report = {
    entries: [],
    totalOriginal: 0,
    totalCompressed: 0,
    totalTokens: 0,
    survivedTokens: 0,
    falsePositives: [],
  };

  for (const file of sessionFiles) {
    test(`compress session: ${file}`, () => {
      const content = readFileSync(join(SESSION_DIR, file), "utf-8");
      const compressed = compress(content);

      const ratio = content.length / Math.max(compressed.length, 1);
      const savings = ((1 - compressed.length / content.length) * 100).toFixed(1);

      // Extract technical tokens and verify survival
      const techTokens = extractTechnicalTokens(content);
      let survived = 0;
      const mangled = [];

      for (const token of techTokens) {
        if (compressed.includes(token)) {
          survived++;
        } else {
          mangled.push(token);
        }
      }

      const fidelity = techTokens.length > 0
        ? ((survived / techTokens.length) * 100).toFixed(1)
        : "100.0";

      report.entries.push({
        file,
        originalChars: content.length,
        compressedChars: compressed.length,
        ratio: ratio.toFixed(2),
        savings: `${savings}%`,
        techTokens: techTokens.length,
        survived,
        fidelity: `${fidelity}%`,
        mangled,
      });

      report.totalOriginal += content.length;
      report.totalCompressed += compressed.length;
      report.totalTokens += techTokens.length;
      report.survivedTokens += survived;
      if (mangled.length > 0) {
        report.falsePositives.push(...mangled.map((t) => ({ file, token: t })));
      }

      // Log per-file results
      console.log(
        `  ${file}: ${content.length} → ${compressed.length} chars (${savings}% savings, ${fidelity}% fidelity, ${techTokens.length} tokens)`
      );

      // Must have meaningful compression
      assert.ok(compressed.length <= content.length, "Compression should not increase size");

      // Fidelity must be >= 90% (we'll target 95% but allow some slack for edge cases)
      if (techTokens.length > 0) {
        const fidelityNum = parseFloat(fidelity);
        assert.ok(
          fidelityNum >= 90,
          `Fidelity ${fidelity}% below 90% threshold. Mangled: ${mangled.join(", ")}`
        );
      }
    });
  }

  test("summary report", () => {
    const overallSavings = (
      (1 - report.totalCompressed / Math.max(report.totalOriginal, 1)) * 100
    ).toFixed(1);
    const overallFidelity = report.totalTokens > 0
      ? ((report.survivedTokens / report.totalTokens) * 100).toFixed(1)
      : "100.0";

    console.log("\n╔══════════════════════════════════════════════╗");
    console.log("║     COMPRESSION INTEGRATION REPORT           ║");
    console.log("╠══════════════════════════════════════════════╣");
    console.log(`║ Sessions tested:   ${report.entries.length.toString().padStart(5)}`);
    console.log(`║ Total original:    ${report.totalOriginal.toString().padStart(5)} chars`);
    console.log(`║ Total compressed:  ${report.totalCompressed.toString().padStart(5)} chars`);
    console.log(`║ Overall savings:   ${overallSavings.padStart(5)}%`);
    console.log(`║ Overall fidelity:  ${overallFidelity.padStart(5)}%`);
    console.log(`║ Tech tokens:       ${report.totalTokens.toString().padStart(5)}`);
    console.log(`║ Survived:          ${report.survivedTokens.toString().padStart(5)}`);
    console.log(`║ False positives:   ${report.falsePositives.length.toString().padStart(5)}`);
    console.log("╚══════════════════════════════════════════════╝");

    if (report.falsePositives.length > 0) {
      console.log("\nFalse positives (mangled technical tokens):");
      for (const fp of report.falsePositives.slice(0, 20)) {
        const preview = fp.token.length > 80 ? fp.token.slice(0, 80) + "..." : fp.token;
        console.log(`  [${fp.file}] ${preview}`);
      }
      if (report.falsePositives.length > 20) {
        console.log(`  ... and ${report.falsePositives.length - 20} more`);
      }
    }

    // Store report data for phase-0 doc generation
    globalThis.__compressReport = report;

    // Overall fidelity must pass 95% threshold
    const fidelityNum = parseFloat(overallFidelity);
    console.log(`\n95% fidelity threshold: ${fidelityNum >= 95 ? "PASS" : "FAIL"} (${overallFidelity}%)`);

    assert.ok(
      fidelityNum >= 95,
      `Overall fidelity ${overallFidelity}% below 95% threshold`
    );
  });
});

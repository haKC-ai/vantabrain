#!/usr/bin/env node

/**
 * VantaBrain MCP Server v3.0
 *
 * Thin entry point — all logic lives in modules/.
 * Security: execFileSync (no shell), safePath (no traversal), proper error logging.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// ── init ─────────────────────────────────────────────────────────────────────

const VAULT = process.env.BRAIN_VAULT;
if (!VAULT) {
  process.stderr.write("BRAIN_VAULT env var not set\n");
  process.exit(1);
}

import { initVault, allNotes, getWriteMd } from "./modules/vault.js";
import { initGit } from "./modules/git.js";
import { logActivity } from "./modules/activity.js";
import { ensureSessionRegistered } from "./modules/live.js";

initVault(VAULT);
initGit(VAULT);

// ── tool imports ─────────────────────────────────────────────────────────────

import { tool_get_kernel, tool_learn, tool_track_pattern, tool_update_kernel } from "./modules/kernel.js";
import {
  tool_recall, tool_remember, tool_session_log,
  tool_link_notes, tool_git_sync, tool_git_pull,
  tool_list_recent, tool_read_note, tool_vault_status,
} from "./modules/sessions.js";
import { tool_fleet_status } from "./modules/fleet.js";
import { tool_live_status, tool_live_toggle, tool_session_list, tool_session_resume } from "./modules/live.js";
import { tool_vault_lint } from "./modules/lint.js";
import { tool_vault_index, tool_vault_ingest, tool_vault_synthesize } from "./modules/wiki.js";
import {
  tool_usage_status,
  tool_account_list, tool_account_use, tool_account_status,
  tool_route_status, tool_route_set_policy, tool_route_handoff, tool_route_evaluate,
} from "./modules/router-tools.js";
import {
  tool_daemon_status, tool_daemon_start, tool_daemon_stop,
  tool_daemon_claim, tool_daemon_seal, tool_daemon_release,
  tool_daemon_note, tool_daemon_ask, tool_daemon_log,
} from "./modules/daemon.js";

// ── server ───────────────────────────────────────────────────────────────────

const server = new Server(
  { name: "obsidian-brain", version: "3.0.0" },
  { capabilities: { tools: {} } }
);

const TOOLS = [
  {
    name: "recall",
    description: "Search VantaBrain for relevant notes. Pulls latest from git first. Always call before starting work on any topic.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, max_results: { type: "number" } }, required: ["query"] },
  },
  {
    name: "remember",
    description: "Write or update any note in VantaBrain. Auto-injects [[wikilinks]] to related existing notes.",
    inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, tags: { type: "array", items: { type: "string" } }, append: { type: "boolean" } }, required: ["path", "content"] },
  },
  {
    name: "session_log",
    description: "Log session summary. Auto-creates stub learnings, syncs todos to GitHub project, commits and pushes to git.",
    inputSchema: { type: "object", properties: { project: { type: "string" }, summary: { type: "string" }, learned: { type: "array", items: { type: "string" } }, used: { type: "array", items: { type: "string" } }, errors: { type: "array", items: { type: "string" } }, next: { type: "array", items: { type: "string" } }, sync: { type: "boolean" } }, required: ["summary"] },
  },
  {
    name: "get_kernel",
    description: "CALL AT EVERY SESSION START. Pulls latest from git, loads identity + patterns + rules. Returns rich status header.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "learn",
    description: "Save a discrete learning to learnings/. Creates a dedicated note per topic with wikilinks.",
    inputSchema: { type: "object", properties: { topic: { type: "string" }, content: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["topic", "content"] },
  },
  {
    name: "track_pattern",
    description: "Record an effective pattern or anti-pattern to the kernel.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, example: { type: "string" }, anti: { type: "boolean" } }, required: ["name", "description"] },
  },
  {
    name: "link_notes",
    description: "Add a [[wikilink]] from one note to another with optional context.",
    inputSchema: { type: "object", properties: { from_path: { type: "string" }, to_path: { type: "string" }, context: { type: "string" } }, required: ["from_path", "to_path"] },
  },
  {
    name: "git_sync",
    description: "Manually commit and push all vault changes.",
    inputSchema: { type: "object", properties: { message: { type: "string" } } },
  },
  {
    name: "git_pull",
    description: "Pull latest VantaBrain from remote.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "update_kernel",
    description: "Replace the body content of a kernel file (identity, patterns, anti-patterns, tools, rules).",
    inputSchema: { type: "object", properties: { section: { type: "string" }, content: { type: "string" } }, required: ["section", "content"] },
  },
  {
    name: "list_recent",
    description: "List recently modified VantaBrain notes.",
    inputSchema: { type: "object", properties: { n: { type: "number" } } },
  },
  {
    name: "read_note",
    description: "Read a specific note by vault-relative path.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "vault_status",
    description: "Show VantaBrain health: note counts by directory, recent activity log, git status, recent commits.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "fleet_status",
    description: "Show fleet status: local Claude Code projects and remote SSH hosts with enrollment state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "live_status",
    description: "Check brain-live daemon status, active sessions, sync state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "live_toggle",
    description: "Start or stop the brain-live daemon.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["start", "stop"] } }, required: ["action"] },
  },
  {
    name: "session_list",
    description: "List active, stale, and recent completed sessions across all machines.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "session_resume",
    description: "Load context from a previous session. Pass a session log filename, session ID prefix, or project name.",
    inputSchema: { type: "object", properties: { session_id: { type: "string", description: "Session log filename, session ID prefix, or project name" } }, required: ["session_id"] },
  },
  {
    name: "vault_lint",
    description: "Read-only health check. Surfaces stale notes, orphans (no inbound wikilinks), near-duplicate slugs, stub notes, and notes missing frontmatter. Run periodically to prevent vault decay.",
    inputSchema: { type: "object", properties: { stale_days: { type: "number" }, dup_threshold: { type: "number" }, stub_chars: { type: "number" }, max_per_category: { type: "number" } } },
  },
  {
    name: "vault_index",
    description: "Regenerate index.md at vault root — a Karpathy-style content catalog of every projects/, learnings/, errors/, and synthesis/ note with one-line summaries. Read this after get_kernel to know what already exists before writing.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "vault_ingest",
    description: "Impact analysis for a new fact or source. Given a topic, returns the projects/learnings/errors pages that already mention it as a punch list — the LLM then calls remember to update each. Distinct from recall in that it's structured for 'what does this affect?' rather than 'what do we know?'.",
    inputSchema: { type: "object", properties: { topic: { type: "string" }, summary: { type: "string" }, max: { type: "number" } }, required: ["topic"] },
  },
  {
    name: "vault_synthesize",
    description: "File a synthesized answer back into the vault as a durable note in synthesis/. Use after a recall produces a useful answer that should not evaporate into chat history. Implements 'queries compound' from the wiki pattern.",
    inputSchema: { type: "object", properties: { topic: { type: "string" }, content: { type: "string" }, sources: { type: "array", items: { type: "string" } }, tags: { type: "array", items: { type: "string" } } }, required: ["topic", "content"] },
  },
  {
    name: "usage_status",
    description: "Show token usage per Claude profile across 5h/24h/7d rolling windows.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "account_list",
    description: "List all configured accounts (claude profiles + providers) with state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "account_use",
    description: "Set the active account for the next spawned Claude Code session.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "account_status",
    description: "Show the active account and recent swap history.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "route_status",
    description: "Show router state: policy, threshold, active account, per-account windows.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "route_set_policy",
    description: "Set router policy: 'code' (default), 'plan', or 'review'.",
    inputSchema: { type: "object", properties: { policy: { type: "string" } }, required: ["policy"] },
  },
  {
    name: "route_handoff",
    description: "Force a hard handoff to the other Claude account immediately.",
    inputSchema: { type: "object", properties: {
      reason: { type: "string" }, priorSessionId: { type: "string" }, cwd: { type: "string" }
    } },
  },
  {
    name: "route_evaluate",
    description: "Re-evaluate the router state and act on the decision (idempotent).",
    inputSchema: { type: "object", properties: {
      priorSessionId: { type: "string" }, cwd: { type: "string" }
    } },
  },
  {
    name: "daemon_status",
    description: "Show parallel-session daemon status: running state, project, claims, commit count, recent channel activity.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "daemon_start",
    description: "Start the parallel-session daemon for a project directory. Workers edit the canonical tree; daemon handles git commit/push/deploy.",
    inputSchema: { type: "object", properties: { project_dir: { type: "string", description: "Absolute path to the canonical git tree" }, runtime_dir: { type: "string", description: "Optional runtime/deploy directory" }, channel_log: { type: "string", description: "Optional channel log path (default: /tmp/brain-daemon.log)" } }, required: ["project_dir"] },
  },
  {
    name: "daemon_stop",
    description: "Stop the running parallel-session daemon.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "daemon_claim",
    description: "Claim a slice before editing. Reserves paths so the daemon can track ownership and warn on overlaps.",
    inputSchema: { type: "object", properties: { slice: { type: "string", description: "Slice name (e.g. 'auth-refactor', 'fix-nav')" }, paths: { type: "string", description: "Comma-separated file/dir paths being claimed" } }, required: ["slice"] },
  },
  {
    name: "daemon_seal",
    description: "Seal a slice — signals the daemon to commit, push, and deploy. Ensure all files are saved first.",
    inputSchema: { type: "object", properties: { slice: { type: "string", description: "Slice name to seal" }, paths: { type: "string", description: "Comma-separated paths. Use '-' for runtime-only SEAL." } }, required: ["slice"] },
  },
  {
    name: "daemon_release",
    description: "Release a claimed slice without sealing (abandon the claim).",
    inputSchema: { type: "object", properties: { slice: { type: "string", description: "Slice name to release" } }, required: ["slice"] },
  },
  {
    name: "daemon_note",
    description: "Post a note to the daemon channel (informational, no action required).",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "daemon_ask",
    description: "Post a blocking question to the daemon channel. Daemon will flag it for human decision.",
    inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  {
    name: "daemon_log",
    description: "Read recent lines from the daemon channel log.",
    inputSchema: { type: "object", properties: { n: { type: "number", description: "Number of lines to show (default 30)" } } },
  },
];

// ── dispatch ─────────────────────────────────────────────────────────────────

const HANDLERS = {
  recall:           (args) => tool_recall(args),
  remember:         (args) => tool_remember(args),
  session_log:      (args) => tool_session_log(args),
  get_kernel:       ()     => tool_get_kernel(),
  learn:            (args) => tool_learn(args),
  track_pattern:    (args) => tool_track_pattern(args),
  link_notes:       (args) => tool_link_notes(args),
  git_sync:         (args) => tool_git_sync(args),
  git_pull:         ()     => tool_git_pull(),
  update_kernel:    (args) => tool_update_kernel(args),
  list_recent:      (args) => tool_list_recent(args),
  read_note:        (args) => tool_read_note(args),
  vault_status:     ()     => tool_vault_status(),
  fleet_status:     ()     => tool_fleet_status(),
  live_status:      ()     => tool_live_status(),
  live_toggle:      (args) => tool_live_toggle(args),
  session_list:     ()     => tool_session_list(),
  session_resume:   (args) => tool_session_resume(args),
  vault_lint:       (args) => getWriteMd() ? tool_vault_lint(args || {}) : "vault_lint disabled (WRITE_MD=false, PG-only mode)",
  vault_index:      ()     => getWriteMd() ? tool_vault_index() : "vault_index disabled (WRITE_MD=false, PG-only mode)",
  vault_ingest:     (args) => tool_vault_ingest(args),
  vault_synthesize: (args) => getWriteMd() ? tool_vault_synthesize(args) : "vault_synthesize disabled (WRITE_MD=false, PG-only mode)",
  usage_status:     ()     => tool_usage_status(),
  account_list:     ()     => tool_account_list(),
  account_use:      (args) => tool_account_use(args),
  account_status:   ()     => tool_account_status(),
  route_status:     ()     => tool_route_status(),
  route_set_policy: (args) => tool_route_set_policy(args),
  route_handoff:    (args) => tool_route_handoff(args),
  route_evaluate:   (args) => tool_route_evaluate(args),
  daemon_status:    ()     => tool_daemon_status(),
  daemon_start:     (args) => tool_daemon_start(args),
  daemon_stop:      ()     => tool_daemon_stop(),
  daemon_claim:     (args) => tool_daemon_claim(args),
  daemon_seal:      (args) => tool_daemon_seal(args),
  daemon_release:   (args) => tool_daemon_release(args),
  daemon_note:      (args) => tool_daemon_note(args),
  daemon_ask:       (args) => tool_daemon_ask(args),
  daemon_log:       (args) => tool_daemon_log(args || {}),
};

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  ensureSessionRegistered(name, args);

  const handler = HANDLERS[name];
  if (!handler) {
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }

  try {
    const result = await handler(args);
    return { content: [{ type: "text", text: String(result) }] };
  } catch (err) {
    logActivity("error", name, err.message);
    process.stderr.write(`[${name}] error: ${err.stack}\n`);
    return { content: [{ type: "text", text: `VantaBrain error in ${name}: ${err.message}` }], isError: true };
  }
});

// ── start ────────────────────────────────────────────────────────────────────

logActivity("start", "server", `started · vault: ${VAULT} · ${allNotes().length} notes`);

const transport = new StdioServerTransport();
await server.connect(transport);

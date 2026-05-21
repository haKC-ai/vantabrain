# Architecture

VantaBrain is four independent processes sharing one PostgreSQL database. None of them require the others to be running.

## Processes

| Process | Path | Default port | Purpose |
|---|---|---|---|
| MCP server | `mcp/server.js` | (stdio) | Talks to Claude Code over the Model Context Protocol. 23 tools covering vault read/write, fleet status, account routing, live mode. |
| Web dashboard | `web/server.js` | 3300 | Hono server. Serves a SPA + REST under `/api/*`. Reads PG. |
| Auth service | `auth/server.js` | 3200 | Optional. Issues JWTs after TOTP verification. Generates an ES256 keypair on first run, stores it in PG. |
| Jira CLI + sweeper | `integrations/jira/` | — | `dc` CLI for session governance + ticket lifecycle. Sweeper daemon runs as systemd unit and posts stale-warning comments. |

## Data model

One PostgreSQL database with two logical schemas:

**brain** (MCP server + web dashboard own these):
- `brain_kernel` — identity, patterns, anti-patterns, rules, tools
- `brain_notes` — vault notes by slug, with optional compressed payload + embedding
- `brain_sessions` — Claude Code session activity stream
- `brain_decisions`, `brain_plans`, `brain_tasks`, `brain_learnings` — agent-coordination tables (consumed by the planner/implementer/reviewer agents)
- `brain_compactions` — PreCompact hook checkpoints
- `accounts`, `usage_events`, `active_account` — multi-account routing
- `users`, `api_tokens`, `jwt_keys` — auth service (only used if `auth/` is running)

**jira / session governance** (`integrations/jira/` owns these):
- `vantabrain_sessions` — session identity, heartbeat, current ticket, host
- `vantabrain_ticket_claims` — which session is holding which ticket
- `vantabrain_session_logs` — markdown session log embeddings (pgvector)
- `vantabrain_prior_art_queries` — audit log of duplicate-hunt searches

The schemas live in the same PG instance for convenience. There is no enforced FK between them; the integration is loose — the Jira CLI reads `$DC_SESSION_IDENTITY` from the environment, written there by the user's shell or by `brain-hook-micromanage`.

## Compression

All content stored in `brain_notes.compressed` goes through `mcp/compress.js` first — a deterministic, lossless-on-decompression text compressor designed to keep MCP context windows small. URLs, code blocks, fenced content, and file paths are preserved verbatim.

## Hooks

`bin/brain-hook-*` are bash scripts that get invoked by Claude Code's hook system (configured via `_claude/settings.template.json`). They forward session events to the web dashboard's `/api/hook/*` endpoints and emit `additionalContext` JSON back to Claude Code on `SessionStart`.

`brain-hook-micromanage` is the bridge into the Jira integration — it auto-claims tickets, posts heartbeats, and runs a context-patrol on every 10th prompt.

## Fleet

`bin/brain-fleet` discovers other machines via SSH config and pushes the brain config + agents to them. Discovery is read-only; enrollment is opt-in per host. Harvested artifacts go in `fleet/harvested/` (gitignored).

## Failure modes

- **No `$DATABASE_URL`** — MCP server, web dashboard, auth, and the Jira CLI all fail loud at startup.
- **No `$JIRA_PROJECT_KEY`** — `dc` CLI refuses to start. Tickets never get written into the wrong project.
- **`$DASHBOARD_URL` unset** — hook scripts skip dashboard notifications silently. Hooks never block Claude Code.
- **MCP server unreachable** — Claude Code surfaces the connection failure but otherwise functions normally.
- **Jira unreachable** — `dc` returns exit code 3 on the affected command. Pre-commit hooks exit 13.

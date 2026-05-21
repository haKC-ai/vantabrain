# MCP tools

The `mcp/` server exposes these 23 tools over the Model Context Protocol. Tool definitions live in `mcp/server.js`; the handler implementations are split across `mcp/modules/*.js`.

## Vault (read + write)

| Tool | Inputs | Purpose |
|---|---|---|
| `get_kernel` | — | Pull identity, patterns, anti-patterns, rules, tools as one block. Always call this at session start. |
| `recall` | `topic` | Load relevant notes by topic. Hits PG first, falls back to markdown. |
| `remember` | `content`, optional `slug`, `tags` | Write a fact / decision / architecture note. Compressed before storage. |
| `learn` | `content`, optional `slug`, `tags`, `force_new` | Append a new learning. Idempotent on similar slugs. |
| `track_pattern` | `pattern`, `anti?` | Record a pattern that worked (or didn't). Writes to `_kernel/patterns.md` and PG. |
| `session_log` | `summary`, `project?`, optional `learned/used/errors/next` arrays, `sync` | End-of-session log. Compresses, writes to PG, optionally `git_sync`. |
| `link_notes` | `from`, `to` | Add a wikilink between two notes. |
| `update_kernel` | `section`, `content` | Edit a specific kernel section (identity, patterns, rules, tools, compact, anti-patterns). |
| `list_recent` | `limit?` | List recent notes by mtime. |
| `read_note` | `slug` | Fetch one note's full content. |
| `vault_status` | — | Note counts by directory, recent activity log, git status, recent commits. |
| `vault_lint` | optional flags | Run the linter over all notes. |

## Wiki / synthesis

| Tool | Inputs | Purpose |
|---|---|---|
| `vault_index` | — | Rebuild the auto-index (links + counts). |
| `vault_ingest` | `path` | Import a markdown file or directory into the vault. |
| `vault_synthesize` | `topic` | Roll up multiple notes on a topic into a single summary note. |

## Git

| Tool | Inputs | Purpose |
|---|---|---|
| `git_sync` | `message?` | Commit + push the vault. |
| `git_pull` | — | Pull the vault. |

## Fleet

| Tool | Inputs | Purpose |
|---|---|---|
| `fleet_status` | — | Local Claude Code projects + remote SSH hosts with enrollment state. |

## Routing (multi-account)

| Tool | Inputs | Purpose |
|---|---|---|
| `usage_status` | — | Per-account usage and limits. |
| `account_list` | — | List enrolled accounts. |
| `account_use` | `name` | Switch active account. |
| `account_status` | — | Show active account. |
| `route_status` | — | Current routing policy + last decision. |
| `route_set_policy` | `policy` | Update routing rules. |
| `route_handoff` | `target` | Force a handoff to a specific account. |
| `route_evaluate` | — | Re-evaluate the routing decision now. |

## Live mode

| Tool | Inputs | Purpose |
|---|---|---|
| `live_status` | — | Daemon state, last sync time, sync count. |
| `live_toggle` | `enable?` | Start / stop the live daemon. |
| `session_list` | — | Active + recent sessions across the fleet. |
| `session_resume` | `id` | Re-attach to a session. |

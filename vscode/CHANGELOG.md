# Changelog

## 0.2.4 — 2026-04-07

- **Live Brain HUD webview** — full-pane animated dashboard with plugin grid, vault sparklines, active session feed, cost ticker, and pulsing heartbeat ring
- **File decorations** — workspace folders show enrollment state as a colored badge (green = enrolled, yellow = drifted stub, gray = unenrolled)
- **`vantabrain.openHud`** command + status bar shortcut
- **`vantabrain.hudRefreshInterval`** + **`vantabrain.fileDecorations`** settings
- README rewritten to reflect the full 0.2.x feature surface

## 0.2.3 — 2026-04-06

- Bulk **Refresh All Stale Stubs** command — rewrites every drifted CLAUDE.md across the fleet at once
- Per-project Refresh Stub action surfaced in the Fleet tree
- Confirmation dialog explains backup + `## Project context` preservation

## 0.2.2 — 2026-04-06

- **Brain Hook Context indicator** added as second status bar item
- Tooltip lists context bytes, project note presence, recent sessions, every active plugin
- Click opens the full SessionStart payload as a markdown document in a new editor tab
- Cached `/api/session/prep` with 5-minute TTL to stop status bar flap

## 0.2.1 — 2026-04-06

- **Plugins panel** added to the activity bar
- Three buckets: Enabled / Installed but disabled / Top available (by install count)
- Inline `install`, `enable`, `disable` actions per plugin
- `vantabrain.togglePlugin` and `vantabrain.installPlugin` commands

## 0.2.0 — 2026-04-06

- Sixth tree view (Plugins) wired into the activity bar container
- `enrollProjectByName` command for enrolling discovered projects
- Status bar tooltip rebuilt as a multi-line markdown payload

## 0.1.0 — 2026-04-06

- Initial release
- 5 sidebar tree views: Status, Fleet, Sessions, Settings, Learnings & Activity
- Status bar with machine count, active sessions, cost, current project
- 7 commands: Refresh, Auto Sync, Scan Fleet, Enroll Project, Push Settings, Open Dashboard, Toggle Setting
- V-brain-chip logo in activity bar and extension icon
- Auto-refresh on configurable interval (default 30s)
- Cost breakdown by model with token counts
- Active session preview with last prompt/response
- Fleet view with platform details, session counts, enrollment status
- Settings view with permissions, MCP servers, hooks, env vars

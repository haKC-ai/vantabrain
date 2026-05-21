# VantaBrain for VS Code

Persistent memory, fleet management, plugin orchestration, and a live session HUD for Claude Code — all from your sidebar.

## What the extension does

- **Six sidebar panels** — Status, Fleet, Sessions, Settings, Learnings & Activity, Plugins. Each surfaces a slice of the VantaBrain dashboard inside VS Code.
- **Two status-bar indicators** — overall VantaBrain state (machines, live sessions, cost, current project) and the Brain Hook Context indicator (size of the SessionStart payload Claude will receive for the current workspace).
- **Live Brain HUD webview** — animated dashboard with plugin grid, vault sparklines, active session feed, and a cost ticker. Auto-refreshes from the dashboard's `/api/brain` and `/api/plugins` endpoints.
- **CLAUDE.md stub manager** — refresh a single drifted stub or bulk-refresh every stale stub across the fleet.
- **Workspace folder decorations** — green = enrolled, yellow = drifted stub, gray = unenrolled.
- **No outbound network calls** — the extension only talks to the local VantaBrain dashboard at the URL you configure.

## Install

### From the bundled `.vsix`

```bash
code --install-extension vscode/vantabrain-0.2.5.vsix
```

Or from inside VS Code: `Extensions: Install from VSIX…` and pick `vscode/vantabrain-0.2.5.vsix`.

### Build from source

```bash
cd vscode
npm install
npm run package      # produces vantabrain-<version>.vsix in the vscode/ directory
code --install-extension vantabrain-<version>.vsix
```

The CI workflow runs `vsce package` against this directory on every PR — see [.github/workflows/ci.yml](../.github/workflows/ci.yml).

## Configuration

| Setting | Default | Description |
|---|---|---|
| `vantabrain.dashboardUrl` | `http://localhost:3300` | URL of the VantaBrain web dashboard. The extension talks only to this URL. |
| `vantabrain.mcpServerUrl` | `""` | Optional URL of the MCP server when exposed over HTTP. Leave empty if Claude Code reaches the MCP server via stdio. |
| `vantabrain.authServerUrl` | `""` | Optional URL of the auth service. Leave empty for single-user / local mode. |
| `vantabrain.refreshInterval` | `30` | Auto-refresh interval in seconds for the trees + status bar. |
| `vantabrain.hudRefreshInterval` | `5` | Live HUD webview refresh interval in seconds (minimum 2). |
| `vantabrain.fileDecorations` | `true` | Render enrollment state as a colored badge on workspace folders. |

Settings live under `Preferences → Settings → Extensions → VantaBrain`.

## Commands

| Command | Description |
|---|---|
| `VantaBrain: Refresh` | Refresh all panels and both status-bar items |
| `VantaBrain: Auto Sync` | Full sync (scan, enroll, harvest, merge settings) |
| `VantaBrain: Scan Fleet` | Discover local and remote projects |
| `VantaBrain: Enroll Current Project` | Enroll the open workspace |
| `VantaBrain: Open Web Dashboard` | Open `vantabrain.dashboardUrl` in your browser |
| `VantaBrain: Open Live HUD` | Open the animated brain HUD inside VS Code |
| `VantaBrain: Show Hook Context` | Open the SessionStart payload for the current workspace as a markdown document |
| `VantaBrain: Refresh CLAUDE.md Stub` | Refresh a single project's stub (preserves content below `## Project context`) |
| `VantaBrain: Refresh All Stale Stubs` | Bulk-refresh every drifted CLAUDE.md across the fleet |
| `VantaBrain: Toggle Plugin` | Enable or disable an installed plugin |
| `VantaBrain: Install Plugin` | Install a plugin from the dashboard marketplace |
| `VantaBrain: Toggle Setting` | Quick-pick to change model or effort level fleet-wide |

## Known limitations

- The Live HUD webview's animation refresh is rate-limited to a minimum of 2 seconds per frame to keep CPU use sane.
- File decorations are best-effort — VS Code does not fire decoration refreshes for every git index event, so a manual `VantaBrain: Refresh` may be needed after large rebases.
- The plugin marketplace UI is opinionated about its bucket layout (Enabled / Installed-disabled / Top available). Custom bucket schemes are not currently configurable.

## Footnote

The committed `vantabrain-0.2.5.vsix` binary was built under the legacy `vantagrid` publisher namespace; a rebuild under the `hakc-ai` publisher is planned. The source `package.json` in this directory is already on the new namespace, so any local `npm run package` produces a fresh `.vsix` under `hakc-ai`.

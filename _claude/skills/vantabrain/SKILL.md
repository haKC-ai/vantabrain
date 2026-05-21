---
name: vantabrain
description: VantaBrain fleet management, sessions, live mode, web dashboard, and auto-sync
---

VantaBrain command router. Parse the argument after `/vantabrain` and execute the matching command.

## Commands

### (no argument) -- Dashboard
Execute: `cd $BRAIN_HOME/cli && npx tsx src/cli.tsx`
Show the output. Quick health overview of vault, fleet, and daemon state.

### on -- Activate VantaBrain mode
Execute: `vantabrain on`
Runs auto-sync (scan → enroll → harvest → git sync), starts daemon, starts web dashboard. Set-and-forget.

### off -- Deactivate VantaBrain mode
Execute: `vantabrain off`
Stops daemon and web dashboard. Removes mode file.

### status -- Full status report
Execute: `vantabrain status`
Shows mode on/off, daemon state, web URL, fleet counts, session count, vault note counts, last git sync.

### auto -- CLI auto-sync
Execute: `vantabrain auto`
Runs scan → enroll → harvest → git sync → start daemon from the terminal.

### scan -- Discover Claude Code installs
Execute: `brain-fleet scan --all`
Scans local filesystem and SSH remotes from ~/.ssh/config. Results saved to $BRAIN_HOME/fleet/inventory.json.

### scan --local -- Local only
Execute: `brain-fleet scan --local`

### scan --remote -- Remote only
Execute: `brain-fleet scan --remote`

### enroll all --yes -- Push config to all projects
Execute: `brain-fleet enroll all --yes`
Copies CLAUDE.md, pre-commit hook, MCP settings, and settings to every discovered project.

### enroll <target> -- Push config to specific target
Execute: `brain-fleet enroll $ARGUMENTS`
Target can be a host alias, local path, or 'all'.

### sessions -- List active and recent sessions
Execute: `cd $BRAIN_HOME/cli && npx tsx src/cli.tsx sessions`
Reads the session registry at $BRAIN_HOME/.live/sessions.json.

### live start -- Start background daemon
Execute: `brain-live start`
Runs sync cycle (git pull/push), session harvesting, and patrol loop on configurable interval.

### live stop -- Stop daemon
Execute: `brain-live stop`

### live status -- Check daemon state
Execute: `brain-live status`
Reports PID, uptime, last sync time.

### fleet -- Fleet enrollment status
Execute: `brain-fleet status`
Shows enrolled local projects and remote hosts, flags stale configs.

### harvest -- Collect unique configs from fleet
Execute: `brain-fleet harvest --all`
Collects settings, custom rules, and plugins from all installs into fleet/harvested/.

### web -- Web dashboard
Execute: `vantabrain web start`
Starts the web dashboard at localhost:3300. Mirrors all CLI and MCP capabilities.

### web stop -- Stop web dashboard
Execute: `vantabrain web stop`
Hunts and kills rogue web server processes.

### web status -- Web dashboard status
Execute: `vantabrain web status`
Reports web server PID, port, and any rogue processes.

### usage -- Router + token usage snapshot
Show usage windows (5h/24h/7d) for every Claude profile plus the current router state (policy, threshold, active account, per-account percentages).

Steps (execute in order):
1. Call the MCP tool `usage_status` and print the resulting table verbatim.
2. Call the MCP tool `route_status` and print the resulting block verbatim.

Do not paraphrase or summarize — show the raw tool output. This is the primary "am I about to blow a window?" check.

### handoff -- Force a hard handoff to the other Claude account
Call the MCP tool `route_handoff` with `reason="manual"`. Surface the returned string (`handoff queued → <target> (reason: manual)` or `no available claude-oauth account to hand off to`). Then call `route_status` and print it so the user sees the new active account.

### autoswitch on -- Re-enable automatic router handoffs
Call the MCP tool `route_set_policy` with `policy=code`. Auto-handoff is implicit when policy is `code` and a window reaches the threshold (90% default). Confirm by calling `route_status` after.

### autoswitch off -- Suspend automatic router handoffs
Execute: `mkdir -p $HOME/VantaBrain && echo off > $HOME/VantaBrain/.router-autoswitch`
The router checks this file before acting. Manual `/vantabrain handoff` still works. Re-enable with `/vantabrain autoswitch on`.

### route code -- Router policy → code (auto-handoff between claude accounts)
Call the MCP tool `route_set_policy` with `policy=code`. Then call `route_status` and print it.

### route plan -- Router policy → plan (recommend gemini for planning work)
Call the MCP tool `route_set_policy` with `policy=plan`. The router will recommend gemini for plan/review work regardless of claude usage. Then call `route_status` and print it.

### route review -- Router policy → review (recommend gemini for review work)
Call the MCP tool `route_set_policy` with `policy=review`. Then call `route_status` and print it.

### use gemini -- Temporary gemini override for the next task
Call the MCP tool `route_set_policy` with `policy=plan`. Tell the user: "router policy set to `plan` — gemini will be recommended until you run `/vantabrain use claude`." Do NOT auto-revert — that's the user's call.

### use claude -- Switch back to auto-routed claude (policy=code)
Call the MCP tool `route_set_policy` with `policy=code`. Then call `route_status` and print it.

### compact -- PreCompact state-save trilogy
**Run this BEFORE the user runs `/compact`**, not after. Compaction summarizes the working window, which discards learned/errors/next state and often drops kernel rules. This command persists everything to the vault first.

Steps (execute in order, do not skip any):

1. Call `session_log` with `sync: false` and full fields:
   - `project` — current project name
   - `summary` — 1-3 sentences of what's been accomplished this session
   - `learned[]` — every discrete tech discovery (tool quirks, API behaviors, env facts) made this session
   - `used[]` — tools/CLIs/APIs/libraries exercised
   - `errors[]` — each error hit this session with the exact resolution
   - `next[]` — remaining tasks, blockers, follow-up work

2. Call `git_sync` with a message like "checkpoint: pre-compact session_log save"

3. Tell the user: "Brain state saved. Safe to run /compact now. I'll re-load kernel after."

After the user actually runs `/compact`, the PostCompact hook will re-inject the kernel automatically — but you should still call `get_kernel` and `recall <project>` explicitly in your first post-compact response to be sure the rules are live.

## Web Dashboard API

The web dashboard at localhost:3300 provides:
- Mode toggle (VantaBrain ON/OFF)
- Auto-sync with step-by-step progress
- Session browser with token stats, cost estimates, model info
- Fleet management with scan, enroll, remote sync/purge
- Stats: token usage by model, cost breakdown, sparkline charts
- Work/personal project filtering
- Kill rogue processes

## Routing

Parse the user's input after `/vantabrain`. If no argument, run the dashboard. Otherwise match the first word to a command above. Pass remaining words as arguments. Show all output directly.

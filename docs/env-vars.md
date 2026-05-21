# Environment variables

Every env var the project reads. See `.env.example` at the repo root for the same list with placeholder values.

## Core (required for any process)

| Var | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | — | PostgreSQL connection string. `pgvector` extension required. `NEON_DSN` accepted as an alias for the Jira integration only. |
| `BRAIN_HOME` | no | `$HOME/VantaBrain` | Where the brain repo is checked out. Used by `bin/` scripts and `_claude/settings.template.json`. |

## MCP server

| Var | Required | Default | Purpose |
|---|---|---|---|
| `BRAIN_AUTH_URL` | no | unset | If set, the MCP server requires JWTs issued by the auth service at this URL. Leave unset for single-user / local mode. |
| `WRITE_MD` | no | `true` | When `false`, MCP write tools skip the markdown filesystem write and only update PG. |
| `BRAIN_VAULT` | no | `$BRAIN_HOME` | Vault root override. |

## Web dashboard

| Var | Required | Default | Purpose |
|---|---|---|---|
| `DASHBOARD_URL` | no | `http://localhost:3300` | URL the dashboard listens on. Hook scripts use this to forward events. |
| `VB_WORK_KEYWORDS` | no | empty | Comma-separated project-name keywords that should render a "work" badge on the dashboard. |

## Auth service

| Var | Required | Default | Purpose |
|---|---|---|---|
| `JWT_SECRET` | yes (if `auth/` is running) | — | Random 64-byte string used to sign refresh tokens. Generate with `openssl rand -base64 64`. |

## Fleet enrollment

| Var | Required | Default | Purpose |
|---|---|---|---|
| `VB_GIT_NAME` | no | unset | If set together with `VB_GIT_EMAIL`, `brain-fleet` will configure git identity on enrolled hosts. If either is unset, the step is skipped — host's existing identity is never overwritten. |
| `VB_GIT_EMAIL` | no | unset | See above. |
| `VB_GIT_USERNAME` | no | unset | Sets `git config --global github.user` on enrolled hosts. |

## Jira integration (`integrations/jira/`)

All four below are **required** for the `dc` CLI to operate. Sourced from `~/.env_jira` in production.

| Var | Required | Default | Purpose |
|---|---|---|---|
| `JIRA_URL` | yes | — | e.g. `https://your-org.atlassian.net` |
| `JIRA_USER_EMAIL` | yes | — | Atlassian account email |
| `JIRA_API_KEY` | yes | — | Atlassian API token |
| `JIRA_PROJECT_KEY` | yes | — | Project key, e.g. `PROJ`. No default — `dc` fails loud if unset. |
| `JIRA_ORG_ID` | no | — | Optional Atlassian organisation ID. |

## Bridge scripts (`bin/brain-hook-*`, `bin/context-monitor`, `bin/brain-patrol`)

| Var | Required | Default | Purpose |
|---|---|---|---|
| `MICROMANAGE_HOME` | no | `$HOME/micromanage` | Where the Python integration is checked out. |
| `MICROMANAGE_VENV_PYTHON` | no | `$MICROMANAGE_HOME/.venv/bin/python` | Python interpreter for the integration. |
| `VB_MONITOR_TICKET` | no | empty | Optional ticket key the context-monitor uses when posting a BLOCKED comment. If unset, the monitor logs the inflation event but does not file a ticket. |
| `VB_PATROL_LOG` | no | `/tmp/micromanage-patrol.log` | Log file for `brain-patrol`. |
| `VB_THRESHOLD_SESSION_HOOK`, `VB_THRESHOLD_MM_START`, `VB_THRESHOLD_MM_PROMPT`, `VB_THRESHOLD_CLAUDE_MD`, `VB_THRESHOLD_TOTAL` | no | 800 / 1000 / 200 / 3500 / 6000 | Hook-output size thresholds (bytes) that trigger inflation alerts. |

# micromanage

Session governance + Jira ticket lifecycle for AI coding agents. Tracks AI sessions as identities with heartbeats, enforces ticket quality before work begins, blocks commits without proper claims, and catches duplicate work before it starts.

## Install

```bash
git clone https://github.com/haKC-ai/vantabrain.git
cd vantabrain/integrations/jira
pip install -e .
```

Requires Python 3.12+.

## Bootstrap

First run on a new machine:

```bash
dc bootstrap
```

Verifies connectivity (Postgres, Jira), runs schema migrations, creates the vault directory, installs git hooks, and writes the default config to `~/.config/micromanage/config.yaml`.

## Credentials

Create these files before running bootstrap. They are never committed.

`~/.env_jira`:
```
JIRA_URL=https://your-org.atlassian.net
JIRA_USER_EMAIL=your-jira-email@example.com
JIRA_API_KEY=your-api-token
JIRA_ORG_ID=your-org-id
JIRA_PROJECT_KEY=PROJ
```

`~/.env_vantabrain`:
```
# Canonical name; NEON_DSN is also accepted as an alias.
DATABASE_URL=<your-postgres-connection-string>
```

`JIRA_PROJECT_KEY` is required and has no default — micromanage refuses to start if it is unset, so tickets never get written into the wrong project.

## First Session

```bash
dc session start
# Outputs: export DC_SESSION_IDENTITY=Agent4217
export DC_SESSION_IDENTITY=Agent4217

dc ticket create
# Interactive: walks through all required fields, runs duplicate hunt

dc ticket claim PROJ-1
# Posts CLAIM comment, creates vault file

# Work on your branch
git checkout -b feat/PROJ-1-add-heartbeat-endpoint
git add .
git commit -m "feat(session): add heartbeat endpoint"

# Post progress
dc ticket comment PROJ-1 PROGRESS

# Done
dc ticket comment PROJ-1 COMPLETE
dc session end
```

## CLI Reference

### Sessions

```
dc session start [--identity NAME]   Start a session, surface stale tickets
dc session list [--stale|--active]   List sessions
dc session release <identity>        Release a session
dc session revive <identity>         Resume a stale session
dc session heartbeat                 Refresh heartbeat (auto-called)
dc session end [--status TYPE]       End session (complete | handoff)
```

### Tickets

```
dc ticket create                       Interactive ticket creation with validation
dc ticket claim <KEY>                  Claim a ticket, post CLAIM comment
dc ticket comment <KEY> <TYPE>         Post structured comment (CLAIM|PROGRESS|HANDOFF|COMPLETE|BLOCKED)
dc ticket force-release <KEY>          Release a held ticket
dc ticket list [--mine|--unassigned]   List tickets
```

### Utilities

```
dc hunt "<problem statement>"          Standalone duplicate check
dc bootstrap                           First-run setup
dc doctor                              Verify connectivity and config
dc hooks install <repo-path>           Install git hooks into a repo
```

## Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | General error |
| 2 | Validation failure |
| 3 | Jira API error |
| 10 | DC_SESSION_IDENTITY not set (pre-commit) |
| 11 | No CLAIM comment found (pre-commit) |
| 12 | Ticket held by different session (pre-commit) |
| 13 | Jira check failed (pre-commit) |
| 20 | No PROGRESS comment (pre-push) |
| 21 | Jira check failed (pre-push) |

## Sweeper Daemon

Runs as a systemd service. Monitors session heartbeats and transitions sessions through the lifecycle: active → idle (15 minutes) → stale (2 hours). Posts warning comments to Jira when a session goes stale. Never auto-releases tickets.

Edit the placeholder paths in `systemd/micromanage-sweeper.service` before enabling:

```bash
sudo cp systemd/micromanage-sweeper.service /etc/systemd/system/
sudo systemctl enable micromanage-sweeper
sudo systemctl start micromanage-sweeper
```

## Architecture

Storage is split:

- **PostgreSQL** holds queryable state — sessions, claims, prior art queries, session log embeddings (pgvector required).
- **Vault directory** (`$XDG_DATA_HOME/vantabrain/vault/` by default) holds human-readable session logs in markdown, organized by ticket key.

The duplicate hunt searches three sources: Jira JQL for keyword matches, pgvector for semantic similarity against past session logs, and `git log` for recent commits across registered repos.

All Jira comments follow a strict format validated by the comment parser. Five types: `CLAIM`, `PROGRESS`, `HANDOFF`, `COMPLETE`, `BLOCKED`. Each has required fields. The parser rejects malformed comments before they reach Jira.

## License

MIT

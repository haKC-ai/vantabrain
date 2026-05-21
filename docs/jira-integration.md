# Jira integration

The `integrations/jira/` directory ships a self-contained Python package (`micromanage`) that adds session governance and ticket lifecycle management on top of any Atlassian Jira project.

It is optional. The MCP server, web dashboard, and CLI work without it.

## What it does

- Generates session identities (`Agent####`) and tracks heartbeats in PostgreSQL.
- Validates ticket quality at creation and at the "In Progress" transition (goal, scope-in, scope-out, acceptance criteria, definition of done, rollback plan for deployable code).
- Posts structured Jira comments in five types: `CLAIM`, `PROGRESS`, `HANDOFF`, `COMPLETE`, `BLOCKED`. Each has required fields enforced by a parser.
- Runs a duplicate-hunt across three sources before new tickets get filed: Jira JQL keyword search, pgvector semantic similarity over past session logs, and `git log` grep over a configurable window.
- Ships a systemd sweeper unit that monitors session heartbeats and posts STALE-WARNING comments on long-silent claims (never auto-releases).
- Provides three Claude Code skills (`/micromanage`, `/micromanage-setup`, `/micromanage-migrate`) covering ticket operations, custom-field setup, and one-shot data migration.

## Setup

```bash
cd integrations/jira
pip install -e .
```

Required env (source these from `~/.env_jira` in production):

```
JIRA_URL=https://your-org.atlassian.net
JIRA_USER_EMAIL=your-jira-account-email
JIRA_API_KEY=your-jira-api-token
JIRA_PROJECT_KEY=PROJ
```

`JIRA_PROJECT_KEY` has **no default** — `dc` exits loud if it is unset, so tickets never land in the wrong project.

Then:

```bash
dc bootstrap     # schema migrations, vault dir, git hooks, config write
dc doctor        # verify Postgres + Jira connectivity
```

## See also

- [`integrations/jira/README.md`](../integrations/jira/README.md) — full CLI reference, exit codes, architecture.
- [`integrations/jira/docs/`](../integrations/jira/) — ticket standards, comment standards, Jira workflow contract.
- [`integrations/jira/skills/`](../integrations/jira/) — Claude Code skill packs.

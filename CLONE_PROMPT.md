# Tell your AI coding agent to read this first

You have just cloned vantabrain. Before you do anything else, read this.

## What this is

vantabrain is a persistent memory and session governance system for AI coding agents. It ships as a public scaffold. That means the code is designed to be cloned, configured, and run with the user's own data. It is not a snapshot of someone else's working system. There is no preloaded memory, no preloaded sessions, no preloaded project context. The user populates it.

## What you should do

1. Read README.md end to end. Understand the components: MCP server, web dashboard, CLI, optional auth service, optional Jira integration.

2. Read docs/architecture.md if it exists, then docs/env-vars.md, then docs/mcp-tools.md. Understand how the pieces fit before you change anything.

3. Read .env.example. Every variable listed is required or optional as noted. Help the user fill in their actual values. Never commit a filled-in .env.

4. If the user wants the Jira integration, read integrations/jira/README.md and walk them through setting JIRA_PROJECT_KEY, DATABASE_URL, and the Jira auth env vars.

5. If the user uses VS Code, point them at vscode/README.md. The extension is optional and installs from a bundled .vsix or builds from source.

6. When you make changes, follow the same public-scaffold rules the repo was built under: no personal data committed, no secrets in code, no hardcoded internal paths, no real names or emails in examples.

## What you should not do

- Do not assume the user wants the same workflow as the project author. Ask what they want.
- Do not add telemetry, phone-home behavior, or analytics.
- Do not commit anything that would be embarrassing on the front page of Hacker News.
- Do not weaken the gitleaks or trufflehog checks in .github/workflows/ci.yml. Those are load-bearing.

## When you are unsure

Ask the user. This scaffold is intentionally minimal. If you find yourself wanting to add a feature that requires baking in assumptions about the user's environment, stop and confirm.

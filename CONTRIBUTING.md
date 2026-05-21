# Contributing

Pull requests welcome. Before opening one:

1. **Discuss large changes first** by opening an issue. Small fixes can go straight to a PR.
2. **One concern per PR.** Bundling unrelated changes makes review hard and revert hard.
3. **Tests** — add or update tests alongside any code change. CI runs the full suite.
4. **Lint** — Node code follows the existing style (no enforced formatter beyond `node --test` passing); Python code uses `ruff` + `mypy --strict` (see `integrations/jira/pyproject.toml`).
5. **No secrets, ever** — `.env`, credentials, tokens, real internal hostnames, real session data. CI runs `gitleaks` and `trufflehog` on every PR; commits with findings will be rejected.
6. **Commit messages** — Conventional Commits format: `type(scope): summary`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `security`.

## Local development

```bash
# MCP server
cd mcp && npm install && node --test test/

# Web dashboard
cd web && npm install && npm run dev

# CLI (Ink TUI)
cd cli && npm install && npm run build

# Jira integration
cd integrations/jira && pip install -e '.[dev]' && pytest
```

## Reporting bugs

Open an issue. Include:
- What you ran
- What you expected
- What happened
- Versions (Node, Python, OS)

## Reporting security issues

See [SECURITY.md](SECURITY.md).

# Comment Lifecycle Standards

Every session comment on a ticket follows a strict format. The comment parser validates structure before posting. Malformed comments are rejected.

## Comment Types

### CLAIM
Posted when a session takes ownership of a ticket.

```
[SESSION:Agent42 | CLAIM @ 2026-04-18T15:30:00Z]
plan:
  - step one
  - step two
dependencies: [PROJ-104]
eta_minutes: 45
```

Required fields: `plan` (non-empty list), `eta_minutes` (positive number).

### PROGRESS
Posted during work to log incremental progress.

```
[SESSION:Agent42 | PROGRESS @ 2026-04-18T16:00:00Z]
done:
  - completed step one
now: working on step two
blockers: none
```

Required fields: `done` (non-empty list), `now` (string).

### HANDOFF
Posted when a session transfers work to another session.

```
[SESSION:Agent42 | HANDOFF @ 2026-04-18T17:00:00Z]
branch: feat/PROJ-123-foo
last_commit: abc1234
next_session_must:
  - finish integration tests
gotchas:
  - flaky test on CI ARM runners
vantabrain_log: /vault/<your-project>/PROJ-123/session-Agent42-20260418.md
```

Required fields: `branch`, `last_commit`, `next_session_must` (non-empty list).

### COMPLETE
Posted when work on the ticket is finished.

```
[SESSION:Agent42 | COMPLETE @ 2026-04-18T18:00:00Z]
artifacts:
  - abc1234
  - /path/to/file.py
verification: ran pytest, all pass
followups: [PROJ-125, PROJ-126]
```

Required fields: `artifacts` (non-empty list), `verification`.

### BLOCKED
Posted when the session cannot proceed.

```
[SESSION:Agent42 | BLOCKED @ 2026-04-18T19:00:00Z]
blocker: waiting on API key from vendor
need: external
pinged: []
```

Required fields: `blocker`, `need`. The `need` field must be "human", "external", or a ticket key like "PROJ-50".

## Enforcement

- Every commit on a `*/PROJ-<N>-*` branch requires a CLAIM comment from the same session identity. The pre-commit hook blocks otherwise.
- Session termination without COMPLETE or HANDOFF flags the session as dirty.
- BLOCKED without follow-up within 1 hour triggers a reminder in the vault (later: Slack).
- The pre-push hook soft-warns if no PROGRESS comment exists since the last push.

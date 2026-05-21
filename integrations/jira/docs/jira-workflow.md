# Jira Workflow Configuration

Project: set via `JIRA_PROJECT_KEY` env (no default — required).

## Required Statuses

1. **To Do** -- default for new tickets
2. **In Progress** -- work actively happening
3. **Done** -- work verified complete

## Transitions

- To Do -> In Progress (requires ticket validation pass)
- In Progress -> Done (requires COMPLETE comment from session)
- In Progress -> To Do (for rejected or descoped work)

## Required Workflow Validations

Before transitioning to In Progress, the ticket must pass `ticket_validator`:

- Title: imperative verb + specific object, 15-80 chars
- Problem statement: min 100 chars
- Acceptance criteria: min 2 testable bullets
- Prior art: must be populated (run `dc hunt` first)
- scope_in and scope_out: both required, scope_out min 1 item
- Definition of done: required
- Rollback plan: required if ticket touches deployable paths

## Session Integration

Every transition into In Progress requires an active session with a CLAIM comment posted.

Every transition into Done requires a COMPLETE comment from the session that held the ticket.

The sweeper daemon monitors held tickets and posts STALE WARNING comments when sessions go silent.

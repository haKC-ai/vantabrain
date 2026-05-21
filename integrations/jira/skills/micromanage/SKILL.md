---
name: micromanage
description: >
  Jira ticket lifecycle helper. Create, update, query tickets in your configured
  project with structured custom fields (Goal, Scope, Acceptance, DoD, Branch,
  Context). Delegates session governance to the `dc` CLI (claim, comment,
  session start/end). Auto-invoked when the user says "create ticket",
  "open ticket", or "dc ticket".
---

# Micromanage — Jira Ticket Skill

Manage tickets in the project named by `$JIRA_PROJECT_KEY` (e.g. `PROJ`) with structured custom fields via the Jira REST API v3. Use the `dc` CLI for session governance.

## Credentials

Read from `~/.env_jira`:
- `JIRA_USER_EMAIL` — Atlassian account email
- `JIRA_API_KEY` — API token

Base URL: `https://example.atlassian.net`
Auth: Basic (`$JIRA_USER_EMAIL:$JIRA_API_KEY`)

## Field Mapping

Load from `~/.config/micromanage/field_map.yaml`. If file missing, run `/micromanage-setup` first.

The mapping file has this structure:
```yaml
custom_fields:
  goal: customfield_NNNNN
  in_scope: customfield_NNNNN
  out_of_scope: customfield_NNNNN
  acceptance_criteria: customfield_NNNNN
  definition_of_done: customfield_NNNNN
  branch: customfield_NNNNN
  context: customfield_NNNNN
  repro_steps: customfield_NNNNN
  expected_behavior: customfield_NNNNN
  actual_behavior: customfield_NNNNN
  logs: customfield_NNNNN
```

## Issue Types

| Name | ID | Use |
|------|-----|-----|
| Epic | 10000 | Top-level work streams |
| Story | 10005 | User-facing features |
| Task | 10006 | Implementation work (default) |
| Sub-task | 10007 | Breakdown of parent task |
| Bug | 10008 | Defects — has extra fields |

## Creating a Ticket

Build the `fields` object and POST to `/rest/api/3/issue`.

### All issue types

```json
{
  "fields": {
    "project": {"key": "PROJ"},
    "issuetype": {"id": "10006"},
    "summary": "Imperative summary, 15-80 chars",
    "priority": {"id": "3"},
    "description": {"type": "doc", "version": 1, "content": [
      {"type": "paragraph", "content": [{"type": "text", "text": "Clean summary paragraph."}]}
    ]},
    "parent": {"key": "PROJ-87"},
    "labels": ["label1"],
    "customfield_GOAL": {"type": "doc", "version": 1, "content": [
      {"type": "paragraph", "content": [{"type": "text", "text": "What this achieves."}]}
    ]},
    "customfield_CONTEXT": {"type": "doc", "version": 1, "content": [
      {"type": "paragraph", "content": [{"type": "text", "text": "repo, paths, stack info"}]}
    ]},
    "customfield_IN_SCOPE": {"type": "doc", "version": 1, "content": [
      {"type": "bulletList", "content": [
        {"type": "listItem", "content": [
          {"type": "paragraph", "content": [{"type": "text", "text": "Scope item 1"}]}
        ]}
      ]}
    ]},
    "customfield_OUT_OF_SCOPE": {"type": "doc", "version": 1, "content": [
      {"type": "bulletList", "content": [
        {"type": "listItem", "content": [
          {"type": "paragraph", "content": [{"type": "text", "text": "Excluded item"}]}
        ]}
      ]}
    ]},
    "customfield_ACCEPTANCE": {"type": "doc", "version": 1, "content": [
      {"type": "bulletList", "content": [
        {"type": "listItem", "content": [
          {"type": "paragraph", "content": [{"type": "text", "text": "Testable criterion"}]}
        ]}
      ]}
    ]},
    "customfield_DOD": {"type": "doc", "version": 1, "content": [
      {"type": "paragraph", "content": [{"type": "text", "text": "Observable end state."}]}
    ]},
    "customfield_BRANCH": "feat/PROJ-42-templates"
  }
}
```

Replace `customfield_GOAL`, etc. with actual IDs from field_map.yaml.

### Bug-specific fields (in addition to above)

```json
{
  "environment": {"type": "doc", "version": 1, "content": [
    {"type": "paragraph", "content": [{"type": "text", "text": "Ubuntu 24.04, Python 3.12"}]}
  ]},
  "customfield_REPRO": {"type": "doc", "version": 1, "content": [...]},
  "customfield_EXPECTED": {"type": "doc", "version": 1, "content": [...]},
  "customfield_ACTUAL": {"type": "doc", "version": 1, "content": [...]},
  "customfield_LOGS": {"type": "doc", "version": 1, "content": [...]}
}
```

### API call

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X POST "https://example.atlassian.net/rest/api/3/issue" \
  -d '{"fields": { ... }}'
```

After creation, claim the ticket:
```bash
dc ticket claim <KEY>
```

## Updating a Ticket

PUT to `/rest/api/3/issue/{key}` with only the changed fields:

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X PUT "https://example.atlassian.net/rest/api/3/issue/PROJ-42" \
  -d '{"fields": {"customfield_GOAL": {"type": "doc", "version": 1, "content": [...]}}}'
```

## Querying Tickets

Use POST to `/rest/api/3/search/jql`:

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X POST "https://example.atlassian.net/rest/api/3/search/jql" \
  -d '{"jql": "project = $JIRA_PROJECT_KEY AND issuetype = Bug ORDER BY created DESC", "maxResults": 50, "fields": ["summary", "status", "issuetype", "priority", "parent", "labels", "customfield_GOAL", "customfield_BRANCH"]}'
```

Custom field JQL examples:
- `"Goal" ~ "auth"` — search Goal text
- `"Branch" = "feat/PROJ-42-templates"` — exact branch match
- `"Acceptance Criteria" ~ "test"` — search acceptance criteria

## Session Governance (via dc CLI)

These operations go through the `dc` CLI, NOT the Jira API directly:

| Operation | Command |
|-----------|---------|
| Start session | `dc session start` |
| End session | `dc session end` |
| Claim ticket | `dc ticket claim PROJ-42` |
| Post progress | `dc ticket comment PROJ-42 PROGRESS` |
| Complete ticket | `dc ticket comment PROJ-42 COMPLETE` |
| Handoff ticket | `dc ticket comment PROJ-42 HANDOFF` |
| Mark blocked | `dc ticket comment PROJ-42 BLOCKED` |
| Check status | `dc status` |
| View roadmap | `dc roadmap` |
| List tickets | `dc ticket list` |

## ADF Format Quick Reference

All textarea custom fields use Atlassian Document Format:

**Paragraph:**
```json
{"type": "paragraph", "content": [{"type": "text", "text": "Content here"}]}
```

**Bullet list:**
```json
{"type": "bulletList", "content": [
  {"type": "listItem", "content": [
    {"type": "paragraph", "content": [{"type": "text", "text": "Item"}]}
  ]}
]}
```

**Wrap in doc:**
```json
{"type": "doc", "version": 1, "content": [ ...nodes... ]}
```

Branch field is a plain string, NOT ADF.

## Priority Values

| ID | Name |
|----|------|
| 1 | Highest |
| 2 | High |
| 3 | Medium (default) |
| 4 | Low |
| 5 | Lowest |

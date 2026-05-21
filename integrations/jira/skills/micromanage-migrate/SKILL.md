---
name: micromanage-migrate
description: >
  One-time migration: parse structured text blocks from existing ticket descriptions in your configured project
  and move data into custom Jira fields. Includes dry-run mode. Run after /micromanage-setup.
---

# Micromanage Migration

Parse existing ticket descriptions in your configured project and move structured data into custom Jira fields.

## Prerequisites

- Custom fields must exist (run `/micromanage-setup` first)
- Field mapping at `~/.config/micromanage/field_map.yaml`
- Credentials in `~/.env_jira`

## Phase 1: Dry Run

### 1. Fetch all DC tickets

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X POST "https://example.atlassian.net/rest/api/3/search/jql" \
  -d '{"jql": "project = $JIRA_PROJECT_KEY ORDER BY key ASC", "maxResults": 200, "fields": ["summary", "description", "issuetype", "status", "parent", "labels"]}'
```

### 2. Parse descriptions

For each ticket, check if description contains structured template format. Look for these section headers (case-insensitive, colon-terminated):

```
TYPE:
TITLE:
CONTEXT:
GOAL:
IN_SCOPE:
OUT_OF_SCOPE:
ACCEPTANCE:
DOD:
BRANCH:
REPRO:
EXPECTED:
ACTUAL:
ENV:
LOGS:
```

**Parsing rules:**
- Section starts at a line matching `^(SECTION_NAME):\s*(.*)$`
- Section content is everything until the next section header or end of text
- Indented lines starting with `- ` are list items
- Content after the colon on the header line is the first line of content
- Strip leading/trailing whitespace from all values

### 3. Report what would change

For each ticket, show:
- Ticket key and summary
- Which sections were found in description
- What each custom field would be set to
- What the cleaned description would look like (first paragraph or GOAL content)
- "SKIP" if no template format detected

Present as a table and ask for confirmation before proceeding.

## Phase 2: Execute Migration

### For each ticket with parsed template data:

1. Load field mapping from `~/.config/micromanage/field_map.yaml`

2. Build update payload:
   - Map parsed sections to custom field IDs
   - Convert text content to ADF format:
     - List items → `bulletList` ADF node
     - Plain text → `paragraph` ADF node
     - Branch → plain string (not ADF)
   - Set `description` to clean summary (remove template blocks)
   - Map `ENV` section → built-in `environment` field (for Bugs only)

3. Update ticket:
```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X PUT "https://example.atlassian.net/rest/api/3/issue/PROJ-NN" \
  -d '{"fields": { ... }}'
```

4. Verify update:
```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  "https://example.atlassian.net/rest/api/3/issue/PROJ-NN?fields=summary,customfield_GOAL"
```

### Batch processing

- Process 10 tickets at a time
- Show results after each batch
- Ask for confirmation before next batch
- Log all changes to `~/.config/micromanage/migration_log.json`:
  ```json
  [
    {"key": "PROJ-42", "status": "migrated", "fields_set": ["goal", "in_scope", "out_of_scope", "acceptance"], "timestamp": "2026-04-19T..."},
    {"key": "PROJ-57", "status": "skipped", "reason": "no template format", "timestamp": "2026-04-19T..."}
  ]
  ```

### Error handling

- If a ticket update fails (4xx/5xx), log the error and continue to next ticket
- Report failures at end of batch
- Failed tickets can be retried individually

## Section-to-Field Mapping

| Description Section | Custom Field Key | Jira Field |
|--------------------|--------------------|------------|
| GOAL | goal | customfield_NNNNN (ADF) |
| IN_SCOPE | in_scope | customfield_NNNNN (ADF) |
| OUT_OF_SCOPE | out_of_scope | customfield_NNNNN (ADF) |
| ACCEPTANCE | acceptance_criteria | customfield_NNNNN (ADF) |
| DOD | definition_of_done | customfield_NNNNN (ADF) |
| BRANCH | branch | customfield_NNNNN (string) |
| CONTEXT | context | customfield_NNNNN (ADF) |
| REPRO | repro_steps | customfield_NNNNN (ADF, Bug only) |
| EXPECTED | expected_behavior | customfield_NNNNN (ADF, Bug only) |
| ACTUAL | actual_behavior | customfield_NNNNN (ADF, Bug only) |
| LOGS | logs | customfield_NNNNN (ADF, Bug only) |
| ENV | — | `environment` (built-in, Bug only) |
| TYPE | — | Already mapped to `issuetype` |
| TITLE | — | Already mapped to `summary` |
| PARENT | — | Already mapped to `parent` |

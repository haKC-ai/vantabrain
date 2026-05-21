---
name: micromanage-setup
description: >
  One-time setup: creates 11 custom Jira fields in the configured Jira project and saves
  field ID mapping. Run once before using /micromanage. Idempotent — safe to re-run.
---

# Micromanage Setup

Create 11 custom Jira fields in the configured Jira project and save the field-to-ID mapping.

## Prerequisites

Credentials in `~/.env_jira`:
- `JIRA_API_KEY`
- `JIRA_USER_EMAIL`

## Steps

### 1. Load credentials

Read `~/.env_jira` and extract `JIRA_USER_EMAIL` and `JIRA_API_KEY`.

### 2. Check existing fields

Fetch all fields to avoid duplicates:

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  "https://example.atlassian.net/rest/api/3/field" | python3 -c "
import json, sys
fields = json.load(sys.stdin)
custom = [f for f in fields if f.get('custom')]
for f in custom:
    print(f'{f[\"id\"]:30s} {f[\"name\"]}')"
```

Check if any of these names already exist: Goal, In Scope, Out of Scope, Acceptance Criteria, Definition of Done, Branch, Context, Repro Steps, Expected Behavior, Actual Behavior, Logs.

### 3. Create missing fields

For each field that does NOT already exist, create it:

**Textarea fields** (Goal, In Scope, Out of Scope, Acceptance Criteria, Definition of Done, Context, Repro Steps, Expected Behavior, Actual Behavior, Logs):

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X POST "https://example.atlassian.net/rest/api/3/field" \
  -d '{"name": "FIELD_NAME", "type": "com.atlassian.jira.plugin.system.customfieldtypes:textarea", "searcherKey": "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher"}'
```

**String field** (Branch):

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  -H "Content-Type: application/json" \
  -X POST "https://example.atlassian.net/rest/api/3/field" \
  -d '{"name": "Branch", "type": "com.atlassian.jira.plugin.system.customfieldtypes:textfield", "searcherKey": "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher"}'
```

### 4. Save field mapping

After creating all fields, save the returned `customfield_NNNNN` IDs to `~/.config/micromanage/field_map.yaml`:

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

Use the `field_map.py` module if running from Python:

```python
from micromanage.field_map import save_field_map
save_field_map({"goal": "customfield_10041", ...})
```

### 5. Verify

Confirm all 11 fields exist:

```bash
curl -s -u "$JIRA_USER_EMAIL:$JIRA_API_KEY" \
  "https://example.atlassian.net/rest/api/3/field" | python3 -c "
import json, sys
EXPECTED = ['Goal', 'In Scope', 'Out of Scope', 'Acceptance Criteria',
            'Definition of Done', 'Branch', 'Context', 'Repro Steps',
            'Expected Behavior', 'Actual Behavior', 'Logs']
fields = json.load(sys.stdin)
names = {f['name'] for f in fields if f.get('custom')}
for e in EXPECTED:
    status = 'OK' if e in names else 'MISSING'
    print(f'  {status}: {e}')"
```

### 6. Report

Print the field mapping and confirm setup is complete. The mapping file location is `~/.config/micromanage/field_map.yaml`.

# Work Item Smoke Test Runbook

Manual smoke test for control-plane work-item coordination functionality.

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Confirm a project exists
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'

# Confirm WRKQ is configured (check for wrkq-enabled projects)
curl -s 'http://127.0.0.1:18420/admin/wrkq/projects' -H 'x-cp-token: dev' | jq .
```

Set variables for the test:
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="control-plane"           # API project ID for work-items
WRKQ_PROJECT_ROOT="rex-control-plane"  # WRKQ CLI project root (may differ from API project ID)
WRKQ_DB="$HOME/.control-plane/projects-wrkq.db"  # canonical WRKQ database
```

## Important Notes

### Project ID vs WRKQ Project Root
- **API calls** use `projectId` (e.g., `control-plane`)
- **WRKQ CLI** uses `WRKQ_PROJECT_ROOT` environment variable (e.g., `rex-control-plane`)
- These may differ! Check the WRKQ database for the correct project root path.

### Session Backends
- **Default backend is ASP** - runs execute against real Claude models
- Use `backendKind: "mock"` for fast tests that don't need real responses
- Model names support both short (`opus`, `sonnet`, `haiku`) and full formats (`claude/opus`)

### Run Status Progression
- `queued` → `injecting` → `running` → `completed` (or `failed`/`cancelled`)
- ASP backend runs typically complete in 3-10 seconds for simple prompts

---

## Test 1: Establish Baseline

List existing work items to know the starting state.

```bash
curl -s "$BASE/admin/work-items?projectId=$PROJECT" -H "$TOKEN" | jq '.workItems | length'
```

**Expected:** A number (could be 0).

---

## Test 2: Create WRKQ Task for Testing

Create a test task using wrkq CLI:

```bash
TASK_SLUG="smoke-test-$(date +%s)"
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq touch inbox/$TASK_SLUG \
  -t "Work Item Smoke Test" \
  -d "Test task for work-item coordination smoke test" \
  --state draft \
  --db "$WRKQ_DB"
```

Get the task UUID:

```bash
TASK_INFO=$(WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq cat --json inbox/$TASK_SLUG --db "$WRKQ_DB")
echo "$TASK_INFO" | jq .
TASK_UUID=$(echo "$TASK_INFO" | jq -r '.[0].uuid')
echo "Task UUID: $TASK_UUID"
```

**Troubleshooting:** If you get "container not found", verify `WRKQ_PROJECT_ROOT` matches an existing project in the database:
```bash
sqlite3 "$WRKQ_DB" "SELECT slug FROM containers WHERE parent_uuid IS NULL"
```

---

## Test 3: Create Work Item from WRKQ Task

```bash
curl -s -X POST "$BASE/admin/work-items/by-wrkq" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"sourceRef\": {
      \"dbPath\": \"$WRKQ_DB\",
      \"taskUuid\": \"$TASK_UUID\"
    },
    \"allowedRoles\": [\"triager\", \"implementer\", \"reviewer\", \"tester\"]
  }" | jq .
```

**Expected:**
```json
{
  "workItem": {
    "workItemId": "...",
    "projectId": "control-plane",
    "sourceKind": "wrkq",
    "sourceRef": {
      "dbPath": "...",
      "taskUuid": "..."
    },
    "taskStateCache": "draft",
    "policy": {
      "allowedRoles": ["triager", "implementer", "reviewer", "tester"]
    },
    "createdAt": ...,
    "updatedAt": ...
  },
  "created": true,
  "roles": [
    { "workItemId": "...", "roleName": "triager", "enabled": true, ... },
    { "workItemId": "...", "roleName": "implementer", "enabled": true, ... },
    ...
  ]
}
```

**Capture the work item ID:**
```bash
WORK_ITEM_ID="<paste-workItemId>"
```

**Note:** If `created: false`, the work item already existed (idempotent creation).

---

## Test 4: Verify Work Item Created

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "workItemId": "...",
  "projectId": "control-plane",
  "sourceKind": "wrkq",
  "sourceRef": { ... },
  "taskStateCache": "draft",
  "policy": { "allowedRoles": [...] },
  "roles": [
    { "roleName": "implementer", "enabled": true, ... },
    { "roleName": "reviewer", "enabled": true, ... },
    { "roleName": "tester", "enabled": true, ... },
    { "roleName": "triager", "enabled": true, ... }
  ],
  "status": {
    "phase": { "activeKinds": [] },
    "alerts": {
      "needsAttention": false,
      "stalled": false,
      "lockConflict": false
    }
  }
}
```

---

## Test 5: List Role Bindings

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roles" -H "$TOKEN" | jq .
```

**Expected:** Array of role bindings with `roleName`, `allowedRunKinds`, `lockRequirements`.

---

## Test 6: Start Work Item Run

**Option A: Real ASP backend (default)** - executes against Claude:
```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "triager",
    "kind": "triage",
    "prompt": "Say hello. Under 10 words.",
    "session": {
      "policy": "new",
      "aspTargetName": "triager"
    }
  }' | jq .
```

**Option B: Mock backend** - for fast iteration without LLM calls:
```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "triager",
    "kind": "triage",
    "prompt": "Analyze this task and provide triage recommendations",
    "session": {
      "policy": "new",
      "backendKind": "mock"
    }
  }' | jq .
```

**Expected:**
```json
{
  "runId": "...",
  "sessionId": "...",
  "status": "injecting",
  "workItemId": "...",
  "roleName": "triager",
  "kind": "triage",
  "workspaceId": "...",
  "role": {
    "roleName": "triager",
    "allowedRunKinds": ["triage", "investigate"],
    "lockRequirements": [...]
  }
}
```

**Note:** Status will be `injecting` or `running` for ASP backend, `queued` for mock.

**Capture run ID for later:**
```bash
RUN_ID="<paste-runId>"
```

---

## Test 7: Verify Role-Kind Validation

Try to start a run with mismatched role/kind:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "reviewer",
    "kind": "implement",
    "prompt": "This should fail",
    "session": {
      "policy": "new",
      "backendKind": "mock"
    }
  }' | jq .
```

**Expected:** `400 Bad Request` - reviewer cannot perform implement kind.

---

## Test 8: List Work Item Runs

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | jq '.runs | length'
```

**Expected:** At least 1 run.

### View Run Details

After run completes, view full details including response:

```bash
curl -s "$BASE/admin/runs/$RUN_ID" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "runId": "...",
  "status": "completed",
  "input": {
    "content": "Say hello. Under 10 words.",
    "truncated": false
  },
  "response": {
    "content": "Hello! How can I help you today?",
    "truncated": false
  },
  "workItemId": "...",
  "roleName": "triager",
  "kind": "triage"
}
```

### Poll for Run Completion (if needed)

For ASP backend runs, poll until status is terminal:

```bash
while true; do
  STATUS=$(curl -s "$BASE/admin/runs/$RUN_ID" -H "$TOKEN" | jq -r '.status')
  echo "Status: $STATUS"
  if [[ "$STATUS" == "completed" || "$STATUS" == "failed" || "$STATUS" == "cancelled" ]]; then
    break
  fi
  sleep 1
done
```

---

## Test 9: Acquire Exclusive Lock

```bash
HOLDER_RUN_ID=$(uuidgen | tr '[:upper:]' '[:lower:]')
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"resource\": \"wrkq_task_write\",
    \"mode\": \"exclusive\",
    \"holderRunId\": \"$HOLDER_RUN_ID\",
    \"ttlMs\": 60000
  }" | jq .
```

**Expected:**
```json
{
  "lockId": "...",
  "resource": "wrkq_task_write",
  "mode": "exclusive",
  "holderRunId": "...",
  "expiresAt": ...
}
```

**Capture the lock ID:**
```bash
LOCK_ID="<paste-lockId>"
```

---

## Test 10: Verify Lock Conflict

Try to acquire a conflicting lock:

```bash
HOLDER_RUN_ID_2=$(uuidgen | tr '[:upper:]' '[:lower:]')
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"resource\": \"wrkq_task_write\",
    \"mode\": \"exclusive\",
    \"holderRunId\": \"$HOLDER_RUN_ID_2\",
    \"ttlMs\": 60000
  }" | jq .
```

**Expected:** `409 Conflict` with error message and conflicts array.

---

## Test 11: Renew Lock TTL

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks/$LOCK_ID/renew" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"ttlMs": 120000}' | jq .
```

**Expected:** Lock returned with extended `expiresAt`.

---

## Test 12: Release Lock

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks/$LOCK_ID/release" \
  -H "$TOKEN" | jq .
```

**Expected:** Lock returned with `releasedAt` set.

---

## Test 13: Append Event

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/events" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type": "note",
    "payload": {"message": "Smoke test event"}
  }' | jq .
```

**Expected:**
```json
{
  "eventId": "...",
  "workItemId": "...",
  "type": "note",
  "payload": {"message": "Smoke test event"},
  "createdAt": ...
}
```

---

## Test 14: List Events

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/events" -H "$TOKEN" | jq '.events | length'
```

**Expected:** At least 1 event.

---

## Test 15: Apply Task Patch (Triager Role)

Open the task via work-item apply endpoint:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/apply" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "triager",
    "actorSlug": "smoke-test",
    "patch": {
      "state": "open",
      "comment": "Task opened via work-item smoke test"
    }
  }' | jq .
```

**Expected:**
```json
{
  "task": {
    "state": "open",
    ...
  },
  "workItemId": "..."
}
```

---

## Test 16: Verify Role Restrictions on Transition

Try an invalid state transition with reviewer role:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/apply" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "reviewer",
    "actorSlug": "smoke-test",
    "patch": {
      "state": "in_progress"
    }
  }' | jq .
```

**Expected:** `403 Forbidden` - reviewer cannot transition to in_progress.

---

## Test 17: Update Blackboard

```bash
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "blackboard": {
      "plan": "Implementation plan from smoke test",
      "notes": ["Note 1", "Note 2"]
    }
  }' | jq .
```

**Expected:** Work item returned with updated blackboard.

---

## Test 18: Shared Lock Compatibility

Acquire multiple shared locks:

```bash
# First shared lock
HOLDER_1=$(uuidgen | tr '[:upper:]' '[:lower:]')
LOCK_1=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"resource\": \"repo_read\",
    \"mode\": \"shared\",
    \"holderRunId\": \"$HOLDER_1\",
    \"ttlMs\": 60000
  }" | jq -r .lockId)
echo "Lock 1: $LOCK_1"

# Second shared lock (should succeed)
HOLDER_2=$(uuidgen | tr '[:upper:]' '[:lower:]')
LOCK_2=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"resource\": \"repo_read\",
    \"mode\": \"shared\",
    \"holderRunId\": \"$HOLDER_2\",
    \"ttlMs\": 60000
  }" | jq -r .lockId)
echo "Lock 2: $LOCK_2"
```

**Expected:** Both locks acquired successfully.

List locks:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/locks" -H "$TOKEN" | jq '.locks | length'
```

**Expected:** At least 2 active locks.

Clean up:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks/$LOCK_1/release" -H "$TOKEN" > /dev/null
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/locks/$LOCK_2/release" -H "$TOKEN" > /dev/null
```

---

## Test 19: SSE Event Stream

In a **separate terminal**, connect to the event stream:

```bash
curl -N "$BASE/admin/work-items/$WORK_ITEM_ID/events?stream=true" \
  -H "$TOKEN" \
  -H 'Accept: text/event-stream'
```

Then append a new event in the original terminal:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/events" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type": "note",
    "payload": {"message": "SSE stream test event"}
  }'
```

**Expected:** Event appears in the SSE stream.

---

## Test 20: Archive Work Item

```bash
ARCHIVED_AT=$(date +%s)000
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"archivedAt\": $ARCHIVED_AT}" | jq .
```

**Expected:** Work item returned with `archivedAt` set.

Verify archived work items are excluded by default:

```bash
curl -s "$BASE/admin/work-items?projectId=$PROJECT" -H "$TOKEN" | jq '.workItems | map(select(.workItemId == "'"$WORK_ITEM_ID"'")) | length'
```

**Expected:** `0` (archived work items excluded).

Include archived:

```bash
curl -s "$BASE/admin/work-items?projectId=$PROJECT&includeArchived=true" -H "$TOKEN" | jq '.workItems | map(select(.workItemId == "'"$WORK_ITEM_ID"'")) | length'
```

**Expected:** `1` (archived work item included).

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Work item creation | Created from WRKQ task with roles |
| Idempotent creation | Same task returns existing work item |
| Role bindings | Roles listed with allowed kinds and lock requirements |
| Lock acquisition | Exclusive and shared locks work correctly |
| Lock conflicts | Conflicting exclusive locks return 409 |
| Lock renewal | TTL extended successfully |
| Lock release | Lock released and marked |
| Event appending | Events stored with correct metadata |
| SSE streaming | Events stream in real-time |
| Task patch apply | Role-validated WRKQ task updates |
| Role restrictions | Invalid transitions rejected with 403 |
| Work item runs | Runs created with role/kind validation |
| Blackboard updates | Shared context stored correctly |
| Work item archiving | Archived items filtered by default |

---

## Cleanup

Archive the test task in WRKQ:

```bash
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq archive inbox/$TASK_SLUG --db "$WRKQ_DB"
```

Work items persist until archived. No other cleanup required for smoke testing.

---

## Troubleshooting

### "container not found" error from wrkq CLI
The `WRKQ_PROJECT_ROOT` doesn't match a project in the database. List available projects:
```bash
sqlite3 "$WRKQ_DB" "SELECT slug FROM containers WHERE parent_uuid IS NULL"
```

### Run stuck in "running" status
- **Mock backend:** This is expected - mock backend never emits completion events
- **ASP backend:** Check CP logs for errors: `tail -100 ~/.control-plane/logs/cp.log`

### Model validation errors
If you see "Model 'X' is not supported by harness", the model name format may be wrong.
Both short (`opus`) and full (`claude/opus`) formats should work after normalization.

### Work item not found in list
Work items may be archived. Use `includeArchived=true` query param:
```bash
curl -s "$BASE/admin/work-items?projectId=$PROJECT&includeArchived=true" -H "$TOKEN" | jq .
```

### Session events not found
Session events are stored separately. Use the work-item events endpoint:
```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/events" -H "$TOKEN" | jq .
```

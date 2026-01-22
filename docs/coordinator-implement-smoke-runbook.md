# Simple Implementation Smoke Test

A minimal smoke test that creates a work item and has Hannibal (coordinator) autonomously add an implementer and execute the task.

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Set variables
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="control-plane"
WRKQ_PROJECT_ROOT="rex-control-plane"
WRKQ_DB="$HOME/.control-plane/projects-wrkq.db"
STATE_DIR="$HOME/praesidium/var/state/control-plane"  # Session logs location
```

Verify project uses ASP backend:
```bash
curl -s "$BASE/admin/projects/$PROJECT" -H "$TOKEN" | jq '.sessionBackend'
# Should show: { "kind": "asp", "harness": "agent-sdk", "model": "opus-4-5" }
```

---

## Test: Hannibal Coordinates an Implementation

### Step 1: Create Task

```bash
TASK_SLUG="simple-impl-$(date +%s)"
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq touch inbox/$TASK_SLUG \
  -t "Create smoke test artifact" \
  -d "Create or update the file smoke-test-artifact.md in the project root with the current timestamp" \
  --state draft \
  --db "$WRKQ_DB"

TASK_INFO=$(WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq cat --json inbox/$TASK_SLUG --db "$WRKQ_DB")
TASK_UUID=$(echo "$TASK_INFO" | jq -r '.[0].uuid')
echo "Task UUID: $TASK_UUID"
```

### Step 2: Create Work Item

```bash
RESULT=$(curl -s -X POST "$BASE/admin/work-items/by-wrkq" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"sourceRef\": {
      \"dbPath\": \"$WRKQ_DB\",
      \"taskUuid\": \"$TASK_UUID\"
    },
    \"allowedRoles\": [\"coordinator\", \"implementer\"]
  }")
echo "$RESULT" | jq .
WORK_ITEM_ID=$(echo "$RESULT" | jq -r '.workItem.workItemId')
echo "Work Item ID: $WORK_ITEM_ID"
```

### Step 3: Initialize Coordinator (Hannibal)

```bash
COORD_RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/ensure-coordinator" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}')
echo "$COORD_RESULT" | jq .
COORDINATOR_MEMBER_ID=$(echo "$COORD_RESULT" | jq -r '.member.memberId')
COORDINATOR_SESSION_ID=$(echo "$COORD_RESULT" | jq -r '.sessionId')
echo "Coordinator Member ID: $COORDINATOR_MEMBER_ID"
echo "Coordinator Session ID: $COORDINATOR_SESSION_ID"
```

### Step 4: Execute Coordination Turn

Hannibal receives the task and should autonomously review it and coordinate implementation:

```bash
COORD_RUN=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$COORDINATOR_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "coord",
    "prompt": "Review the task and coordinate implementation of it."
  }')
echo "$COORD_RUN" | jq .
COORD_RUN_ID=$(echo "$COORD_RUN" | jq -r '.runId')
echo "Coordination Run ID: $COORD_RUN_ID"
```

**Important:** The initial response should show `status: "running"`. If it shows `status: "injecting"`, the run-manager fix may not be deployed.

### Step 5: Verify Run Status (Optional)

Poll run status to verify it stays in `running` during execution:

```bash
for i in 1 2 3 4 5; do
  STATUS=$(curl -s "$BASE/admin/runs/$COORD_RUN_ID" -H "$TOKEN" | jq -r '.status')
  echo "$(date +%H:%M:%S) - Status: $STATUS"
  [ "$STATUS" = "completed" ] || [ "$STATUS" = "failed" ] && break
  sleep 5
done
```

**Expected:** Status should be `running` during execution, then `completed`.

### Step 6: Wait for Completion

```bash
curl -s "$BASE/admin/runs/$COORD_RUN_ID/wait?timeoutMs=300000" -H "$TOKEN" | jq '{status, finalOutput}'
```

**Expected:** `status: "completed"` with output describing the delegation and outcome.

### Step 7: Verify Roster Has Implementer

Hannibal should have added an implementer to the roster:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq '.roster.members | map({roleName, persona, state})'
```

**Expected:** Two members - coordinator and implementer.

### Step 8: Verify File Created

```bash
cat ~/praesidium/control-plane/smoke-test-artifact.md
```

**Expected:** File exists with a timestamp.

### Step 9: Check Work Item Runs

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | jq '.runs | map({runId, roleName, kind, status})'
```

**Expected:** At least two runs - one `coord` run for Hannibal, one `implement` run for the implementer.

---

## Cleanup

```bash
# Archive task
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq archive inbox/$TASK_SLUG --db "$WRKQ_DB"

# Archive work item
ARCHIVED_AT=$(date +%s)000
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"archivedAt\": $ARCHIVED_AT}" | jq '.archivedAt'

# Optionally remove test artifact
rm -f ~/praesidium/control-plane/smoke-test-artifact.md
```

---

## Success Criteria

| Step | Criteria |
|------|----------|
| Work item creation | Returns valid `workItemId` |
| Coordinator init | Returns Hannibal with session bound |
| Turn execution | Initial status is `running` (not `injecting`) |
| Status polling | Status stays `running` during execution |
| Coordination run | Hannibal adds implementer and delegates |
| Roster verification | Contains both coordinator and implementer |
| File verification | `smoke-test-artifact.md` exists with timestamp |
| Run history | Shows both coord and implement runs |

---

## Troubleshooting

### Run stuck in "injecting"
This indicates the run-manager fix is not deployed. The run should transition to `running` immediately.

Check session events log for timing:
```bash
cat $STATE_DIR/sessions/$COORDINATOR_SESSION_ID/events.jsonl | \
  jq -c '{seq, kind, time: (.ts / 1000 | strftime("%H:%M:%S"))}'
```

**Expected order:** `run_queued` → `run_started` → `run_completed`

If `run_started` appears after `run_completed`, rebuild and restart CP:
```bash
cd ~/praesidium/control-plane && bun run build && stackctl restart dev
```

### Hannibal doesn't add implementer
Check if coordination skills are loaded:
```bash
curl -s "$BASE/admin/sessions/$COORDINATOR_SESSION_ID" -H "$TOKEN" | jq '.backend.config.aspTargetName'
# Should show "hannibal"
```

Verify hannibal space includes coordination tools:
```bash
cat ~/praesidium/control-plane/asp-targets.toml | grep -A2 "targets.hannibal"
```

### Run stuck in "running" for too long
Check CP logs:
```bash
tail -50 ~/.control-plane/logs/cp.log | grep -i error
```

Check session events for progress:
```bash
cat $STATE_DIR/sessions/$COORDINATOR_SESSION_ID/events.jsonl | tail -10
```

### "Target not found: hannibal"
```bash
cd ~/praesidium/control-plane
bun run ~/praesidium/agent-spaces/packages/cli/bin/asp.js install
```

### "Project not found" on work item creation
Ensure CP loaded projects:
```bash
curl -s "$BASE/admin/projects" -H "$TOKEN" | jq '.[].projectId'
```

If empty, restart with stackctl:
```bash
stackctl restart dev
```

### Permission denied errors
Check the run output for permission requests:
```bash
curl -s "$BASE/admin/runs/$COORD_RUN_ID" -H "$TOKEN" | jq '.events[] | select(.type == "permission_request")'
```

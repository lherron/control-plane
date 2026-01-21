# Agentchat Smoke Test Runbook

Manual smoke test for agentchat-control-plane integration, testing roster member communication, delivery loop, turn triggering, and claims.

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Confirm a project exists
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'

# Verify agentchat DB exists
ls -la ~/.control-plane/agentchat/agentchat.db
```

Set variables for the test:
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="control-plane"
WRKQ_PROJECT_ROOT="rex-control-plane"
WRKQ_DB="$HOME/.control-plane/projects-wrkq.db"
```

---

## Test 1: Create Work Item with Roster

Create a WRKQ task and work item, then initialize roster with two members.

```bash
TASK_SLUG="agentchat-smoke-$(date +%s)"
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq touch inbox/$TASK_SLUG \
  -t "Agentchat Smoke Test" \
  -d "Test task for agentchat integration" \
  --state draft \
  --db "$WRKQ_DB"

TASK_INFO=$(WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq cat --json inbox/$TASK_SLUG --db "$WRKQ_DB")
TASK_UUID=$(echo "$TASK_INFO" | jq -r '.[0].uuid')
echo "Task UUID: $TASK_UUID"

# Create work item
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

**Expected:** Work item created successfully.

---

## Test 2: Initialize Coordinator

```bash
COORD_RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/ensure-coordinator" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}')
echo "$COORD_RESULT" | jq .
COORDINATOR_ID=$(echo "$COORD_RESULT" | jq -r '.member.memberId')
COORDINATOR_SESSION=$(echo "$COORD_RESULT" | jq -r '.sessionId')
echo "Coordinator: $COORDINATOR_ID (session: $COORDINATOR_SESSION)"
```

**Expected:** Coordinator created with `persona: "hannibal"`, session bound.

---

## Test 3: Add Implementer Member

```bash
IMPL_RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "implementer",
    "persona": "faceman"
  }')
echo "$IMPL_RESULT" | jq .
IMPLEMENTER_ID=$(echo "$IMPL_RESULT" | jq -r '.member.memberId')
echo "Implementer: $IMPLEMENTER_ID"
```

**Expected:** Implementer added with `persona: "faceman"`, no session yet.

---

## Test 4: Verify Agentchat Agents Synced

Check that roster members were synced to agentchat agent rows.

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/agents" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "agents": [
    {
      "id": "<coordinator-id>",
      "channel": "control-plane",
      "transport": "control-plane-session",
      "active": 1,
      "metadata": {
        "projectId": "control-plane",
        "roleName": "coordinator",
        "persona": "hannibal"
      }
    },
    {
      "id": "<implementer-id>",
      "channel": "control-plane",
      "transport": "control-plane-session",
      "active": 1,
      "metadata": {
        "projectId": "control-plane",
        "roleName": "implementer",
        "persona": "faceman"
      }
    }
  ]
}
```

**Key verification:** Both roster members appear as agentchat agents with `transport: "control-plane-session"`.

---

## Test 5: Send Broadcast Message (Admin API)

Send a broadcast message visible to all agents in the channel.

```bash
BROADCAST_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"chat\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"content\": \"Team standup: Starting work on the smoke test task.\"
  }")
echo "$BROADCAST_RESULT" | jq .
BROADCAST_MSG_ID=$(echo "$BROADCAST_RESULT" | jq -r '.messageId')
echo "Broadcast Message ID: $BROADCAST_MSG_ID"
```

**Expected:**
```json
{
  "messageId": 1,
  "deliveries": []
}
```

**Key verification:** Broadcasts create a message but no delivery rows (agents poll/observe).

---

## Test 6: Verify Broadcast in Message History

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/messages" -H "$TOKEN" | jq '.messages[] | {id, kind, from_agent, content}'
```

**Expected:**
```json
{
  "id": 1,
  "kind": "chat",
  "from_agent": "<coordinator-id>",
  "content": "Team standup: Starting work on the smoke test task."
}
```

---

## Test 7: Send DM from Coordinator to Implementer

DMs create delivery rows and can trigger recipient turns.

```bash
DM_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"dm\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"toAgent\": \"$IMPLEMENTER_ID\",
    \"content\": \"Please implement the authentication module. Start with src/auth.ts.\",
    \"triggerTurn\": false
  }")
echo "$DM_RESULT" | jq .
DM_MSG_ID=$(echo "$DM_RESULT" | jq -r '.messageId')
echo "DM Message ID: $DM_MSG_ID"
```

**Expected:**
```json
{
  "messageId": 2,
  "deliveries": [
    {
      "messageId": 2,
      "toAgent": "<implementer-id>",
      "status": "pending"
    }
  ]
}
```

**Key verification:** DM creates a pending delivery for the recipient.

---

## Test 8: Verify Pending Delivery Exists

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/sync" -H "$TOKEN" | jq '.pending'
```

**Expected:**
```json
{
  "pending": [
    {
      "messageId": 2,
      "toAgent": "<implementer-id>",
      "status": "pending"
    }
  ]
}
```

---

## Test 9: Bind Implementer Session (Enable Delivery)

Create a session for the implementer so delivery can succeed.

```bash
IMPL_TURN=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "implement",
    "prompt": "Acknowledge receipt. Say READY."
  }')
echo "$IMPL_TURN" | jq .
IMPL_RUN_ID=$(echo "$IMPL_TURN" | jq -r '.runId')
IMPL_SESSION_ID=$(echo "$IMPL_TURN" | jq -r '.sessionId')
echo "Implementer Run: $IMPL_RUN_ID (session: $IMPL_SESSION_ID)"

# Wait for run to complete
curl -s "$BASE/admin/runs/$IMPL_RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq '{status, finalOutput}'
```

**Expected:** Run completes, implementer now has an active session.

---

## Test 10: Trigger Delivery Loop (Retry Pending)

Force the delivery loop to process pending deliveries.

```bash
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"retryPending": true}' | jq .
```

**Expected:**
```json
{
  "synced": true,
  "pending": [],
  "delivered": 1,
  "failed": 0
}
```

**Key verification:** Pending delivery is now processed (delivered).

---

## Test 11: Verify Delivery Status Changed

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/messages" -H "$TOKEN" | \
  jq '.messages[] | select(.id == '$DM_MSG_ID') | {id, kind, deliveries}'
```

**Expected:**
```json
{
  "id": 2,
  "kind": "dm",
  "deliveries": [
    {
      "status": "delivered",
      "deliveredAt": "..."
    }
  ]
}
```

---

## Test 12: Send DM with Turn Triggering

Send a DM that triggers a turn for the recipient.

```bash
TRIGGER_DM=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"dm\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"toAgent\": \"$IMPLEMENTER_ID\",
    \"content\": \"Urgent: Please confirm you received my previous message about auth.ts.\",
    \"triggerTurn\": true
  }")
echo "$TRIGGER_DM" | jq .
TRIGGER_MSG_ID=$(echo "$TRIGGER_DM" | jq -r '.messageId')
```

**Expected:** Message created with delivery row.

---

## Test 13: Verify Turn Was Triggered

Check that an agentchat.inbox run was enqueued for the implementer.

```bash
# Force delivery
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"retryPending": true}' | jq .

# Check for triggered run (may take a moment)
sleep 2
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | \
  jq '.runs[] | select(.kind == "agentchat.inbox") | {runId, kind, status, memberId}'
```

**Expected:**
```json
{
  "runId": "...",
  "kind": "agentchat.inbox",
  "status": "running" | "completed",
  "memberId": "<implementer-id>"
}
```

**Key verification:** A run with `kind: "agentchat.inbox"` was created for the recipient.

---

## Test 14: Verify Inbox Context Built

Check the triggered run includes the agentchat message in context.

```bash
INBOX_RUN_ID=$(curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | \
  jq -r '.runs[] | select(.kind == "agentchat.inbox") | .runId' | head -1)

# Wait for completion
curl -s "$BASE/admin/runs/$INBOX_RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq .
```

**Expected:** Run completes. The agent should have seen the message from coordinator in its context.

---

## Test 15: Create a File Claim

Test the claims system for file coordination.

```bash
CLAIM_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"agent\": \"$IMPLEMENTER_ID\",
    \"path\": \"src/auth.ts\",
    \"scope\": \"exclusive\",
    \"note\": \"Implementing authentication module\"
  }")
echo "$CLAIM_RESULT" | jq .
```

**Expected:**
```json
{
  "claim": {
    "agent": "<implementer-id>",
    "path": "src/auth.ts",
    "scope": "exclusive",
    "note": "Implementing authentication module"
  },
  "messageId": ...
}
```

**Key verification:** Claim created and a `kind: "claim"` message was broadcast.

---

## Test 16: Verify Claim Exists

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/claims" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "claims": [
    {
      "agent": "<implementer-id>",
      "path": "src/auth.ts",
      "scope": "exclusive",
      "note": "Implementing authentication module"
    }
  ]
}
```

---

## Test 17: Attempt Conflicting Claim (Should Warn)

Try to claim the same file as a different agent.

```bash
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"agent\": \"$COORDINATOR_ID\",
    \"path\": \"src/auth.ts\",
    \"scope\": \"exclusive\"
  }" | jq .
```

**Expected:** Either rejected with conflict error, or accepted with `conflict: true` warning (claims are advisory).

---

## Test 18: Release the Claim

```bash
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"agent\": \"$IMPLEMENTER_ID\",
    \"path\": \"src/auth.ts\"
  }" | jq .
```

**Expected:**
```json
{
  "released": true,
  "messageId": ...
}
```

**Key verification:** Claim released and a `kind: "release"` message was broadcast.

---

## Test 19: Verify Claim Removed

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/claims" -H "$TOKEN" | jq '.claims | length'
```

**Expected:** `0`

---

## Test 20: Test Turn Coalescing

Send multiple DMs rapidly to test coalescing (only one run should be created).

```bash
# Send 3 DMs rapidly
for i in 1 2 3; do
  curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
    -H "$TOKEN" \
    -H 'Content-Type: application/json' \
    -d "{
      \"kind\": \"dm\",
      \"fromAgent\": \"$COORDINATOR_ID\",
      \"toAgent\": \"$IMPLEMENTER_ID\",
      \"content\": \"Message $i of coalescing test\",
      \"triggerTurn\": true
    }" &
done
wait

# Trigger delivery
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"retryPending": true}' | jq .

# Check runs - should see only 1 additional agentchat.inbox run (coalesced)
sleep 2
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | \
  jq '[.runs[] | select(.kind == "agentchat.inbox")] | length'
```

**Expected:** At most 2 `agentchat.inbox` runs total (the one from Test 13 + one coalesced run for the 3 new messages).

**Key verification:** Multiple rapid messages are coalesced into a single triggered turn.

---

## Test 21: Verify All Messages in History

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/messages" -H "$TOKEN" | \
  jq '.messages | map({id, kind, from_agent, to_agent}) | length'
```

**Expected:** 7+ messages (1 broadcast + 1 DM + 1 trigger DM + 1 claim + 1 release + 3 coalesce DMs).

---

## Test 22: Test Message Validation

Attempt to send invalid messages.

```bash
# Empty content
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"chat\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"content\": \"\"
  }" | jq .
```

**Expected:** `400 Bad Request` - content cannot be empty.

```bash
# Invalid kind
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"invalid\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"content\": \"Test\"
  }" | jq .
```

**Expected:** `400 Bad Request` - invalid kind.

---

## Test 23: Verify Agent Sync on State Change

Pause a roster member and verify agentchat agent is updated.

```bash
# Pause implementer
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "paused"}' | jq '.member.state'

# Check agentchat agent
curl -s "$BASE/admin/projects/$PROJECT/agentchat/agents" -H "$TOKEN" | \
  jq '.agents[] | select(.id == "'$IMPLEMENTER_ID'") | {id, active}'
```

**Expected:**
```json
{
  "id": "<implementer-id>",
  "active": 0
}
```

**Key verification:** Roster state changes sync to agentchat agent `active` flag.

---

## Test 24: DM to Paused Agent (Stays Pending)

```bash
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"dm\",
    \"fromAgent\": \"$COORDINATOR_ID\",
    \"toAgent\": \"$IMPLEMENTER_ID\",
    \"content\": \"Are you there?\"
  }" | jq .

# Try to deliver
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"retryPending": true}' | jq '.pending | length'
```

**Expected:** Delivery remains pending (agent is paused/inactive).

---

## Test 25: Reactivate and Deliver

```bash
# Reactivate implementer
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "active"}' | jq '.member.state'

# Deliver pending messages
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"retryPending": true}' | jq .
```

**Expected:**
```json
{
  "synced": true,
  "pending": [],
  "delivered": 1,
  "failed": 0
}
```

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Agent sync | Roster members synced to agentchat agents |
| Broadcast | Messages created without delivery rows |
| DM delivery | Delivery rows created and processed |
| Turn triggering | `triggerTurn=true` creates agentchat.inbox run |
| Coalescing | Multiple rapid DMs coalesce into single run |
| Claims | Create, list, and release claims |
| Claim messages | Claim/release emit broadcast messages |
| Validation | Invalid messages rejected |
| State sync | Roster state changes reflect in agent active flag |
| Paused delivery | DMs to paused agents stay pending |
| Reactivation | Pending messages deliver when agent reactivates |

---

## Cleanup

Archive the test task and work item:

```bash
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq archive inbox/$TASK_SLUG --db "$WRKQ_DB"

ARCHIVED_AT=$(date +%s)000
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"archivedAt\": $ARCHIVED_AT}" | jq '.archivedAt'
```

---

## Troubleshooting

### "Agentchat DB not found"

The DB is created on first access. Ensure CP has initialized:
```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/agents" -H "$TOKEN"
ls -la ~/.control-plane/agentchat/
```

### "Agent not found" for roster member

Roster sync may not have run yet. Force sync:
```bash
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' | jq .
```

### Delivery stuck in pending

Check recipient has:
1. An active session (required for injection)
2. `state: "active"` in roster (required for delivery)

```bash
# Check roster member state
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | \
  jq '.roster.members[] | {memberId, state, activeSessionId: .session.activeSessionId}'
```

### Turn not triggered

Verify:
1. `triggerTurn: true` was passed in the message
2. Recipient has an active session
3. No rate limiting (check `maxAgentchatTurnsPerMinute`)

```bash
# Check for recent runs
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | \
  jq '.runs | map({runId, kind, status, createdAt}) | sort_by(.createdAt) | reverse | .[0:5]'
```

### Claims not working

Claims require valid path format:
- No absolute paths (`/etc/passwd` rejected)
- No path traversal (`../secret` rejected)
- Valid charset only

```bash
# Check validation
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"agent": "test", "path": "../../../etc/passwd", "scope": "exclusive"}'
```

**Expected:** `400 Bad Request` - path validation failed.

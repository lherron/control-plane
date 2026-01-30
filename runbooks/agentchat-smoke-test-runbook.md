# Agentchat Smoke Test Runbook

Manual smoke test for agentchat-control-plane integration, testing roster member communication, delivery loop, turn triggering, and claims.

## Before You Start

**Read the Agent MOTD first** for environment configuration:
```bash
cat ~/praesidium/AGENT_MOTD.md
```

Key paths from MOTD:
- **Runtime data:** `~/praesidium/var/`
- **Logs:** `~/praesidium/var/logs/control-plane/`
- **State:** `~/praesidium/var/state/control-plane/`
- **WRKQ DB:** `~/praesidium/var/db/wrkq.db`

## Prerequisites

### 1. Verify Services Running

```bash
# Check all services via stackctl
stackctl status dev

# Or manually verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .
```

If services are down:
```bash
stackctl restart dev
```

### 2. Verify Project Configuration

The project must have `sessionBackend` configured with `kind: "asp"`:

```bash
# Check project session backend
curl -s 'http://127.0.0.1:18420/admin/projects/wrkq' -H 'x-cp-token: dev' | jq '.sessionBackend'
```

**Required format:**
```json
{
  "kind": "asp",
  "harness": "agent-sdk",
  "model": "sonnet"
}
```

If `null` or using legacy `kind: "agent-sdk"`, update the project:
```bash
curl -s -X PATCH 'http://127.0.0.1:18420/admin/projects/wrkq' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"sessionBackend":{"kind":"asp","harness":"agent-sdk","model":"sonnet"}}' | jq .
```

### 3. Set Test Variables

```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="wrkq"
WRKQ_PROJECT_ROOT="wrkq"
WRKQ_DB="$HOME/praesidium/var/db/wrkq.db"

# Unique run ID to differentiate between test runs
SMOKE_ID="smoke-$(date +%s)"
echo "SMOKE_ID=$SMOKE_ID"
```

---

## Architecture Note: Project Rosters vs Work Item Rosters

**Important:** Agentchat syncs agents from **PROJECT rosters**, not work item rosters.

- **Project roster** (`/admin/projects/:projectId/roster`): Used for agentchat inter-agent communication
- **Work item roster** (`/admin/work-items/:id/roster`): Used for work-item-specific coordination

To use agentchat messaging between agents, ensure members exist in the **project roster**:
```bash
# Check project roster
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq '.roster.members | map({memberId, roleName, persona})'

# Force sync project roster to agentchat agents
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" -H "$TOKEN" -H 'Content-Type: application/json' -d '{}' | jq .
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
echo "WORK_ITEM_ID=$WORK_ITEM_ID"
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
echo "COORDINATOR_ID=$COORDINATOR_ID"
echo "COORDINATOR_SESSION=$COORDINATOR_SESSION"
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
echo "IMPLEMENTER_ID=$IMPLEMENTER_ID"
```

**Expected:** Implementer added with `persona: "faceman"`, no session yet.

---

## Test 4: Verify Agentchat Agents Synced

Agentchat syncs from **project rosters**. First sync, then check agents.

```bash
# Force sync project roster to agentchat
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' | jq .

# Check synced agents
curl -s "$BASE/admin/projects/$PROJECT/agentchat/agents" -H "$TOKEN" | jq .
```

**Expected:** Agents list shows members from the **project roster** (not necessarily the work item roster members created above).

```json
{
  "agents": [
    {
      "id": "<member-id>",
      "channel": "wrkq",
      "transport": "control-plane-session",
      "active": 1,
      "metadata": {
        "projectId": "wrkq",
        "roleName": "...",
        "persona": "..."
      }
    }
  ]
}
```

**Key verification:** Agents have `transport: "control-plane-session"`.

**Note:** For the remaining tests, use agent IDs from the project roster (shown above), not the work item roster.

---

## Test 5: Send Broadcast Message (Admin API)

Send a broadcast message visible to all agents in the channel.

```bash
# Use persona-based addressing (no need to look up UUIDs)
BROADCAST_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"chat\",
    \"fromPersona\": \"hannibal\",
    \"content\": \"[$SMOKE_ID] Smoke test broadcast. Please respond with BROADCAST-ACK-$SMOKE_ID.\"
  }")
echo "$BROADCAST_RESULT" | jq .
BROADCAST_MSG_ID=$(echo "$BROADCAST_RESULT" | jq -r '.messageId')
echo "BROADCAST_MSG_ID=$BROADCAST_MSG_ID"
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
  "from_agent": "<sender-id>",
  "content": "[smoke-1234567890] Smoke test broadcast. Please respond with BROADCAST-ACK-smoke-1234567890."
}
```

**Note:** The `smoke-NNNN` portion will match your `$SMOKE_ID`.

---

## Test 7: Send DM from One Agent to Another

DMs create delivery rows and can trigger recipient turns.

```bash
# Use persona-based addressing
DM_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"dm\",
    \"fromPersona\": \"hannibal\",
    \"toPersona\": \"smokey\",
    \"content\": \"[$SMOKE_ID] Smoke test DM (no trigger). Please respond with DM-ACK-1-$SMOKE_ID.\",
    \"triggerTurn\": false
  }")
echo "$DM_RESULT" | jq .
DM_MSG_ID=$(echo "$DM_RESULT" | jq -r '.messageId')
echo "DM_MSG_ID=$DM_MSG_ID"
```

**Expected:**
```json
{
  "messageId": 2,
  "deliveries": [
    {
      "messageId": 2,
      "toAgent": "<agent2-id>",
      "status": "pending"
    }
  ]
}
```

**Key verification:** DM creates a pending delivery for the recipient.

---

## Test 8: Verify Pending Delivery Exists

```bash
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' | jq '.pending'
```

**Expected:** Array of pending deliveries (may be empty if already delivered).

---

## Test 9: Trigger Delivery Loop (Retry Pending)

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
  "synced": 2,
  "retried": 0,
  "projectId": "wrkq"
}
```

---

## Test 10: Send DM with Turn Triggering

Send a DM that triggers the recipient agent to wake up and respond.

```bash
# Send DM with triggerTurn=true using persona-based addressing
TRIGGER_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"dm\",
    \"fromPersona\": \"hannibal\",
    \"toPersona\": \"smokey\",
    \"content\": \"[$SMOKE_ID] Smoke test DM (with trigger). Please respond with DM-ACK-2-$SMOKE_ID.\",
    \"triggerTurn\": true
  }")
echo "$TRIGGER_RESULT" | jq .
TRIGGER_MSG_ID=$(echo "$TRIGGER_RESULT" | jq -r '.messageId')
echo "TRIGGER_MSG_ID=$TRIGGER_MSG_ID"
```

**Expected:**
```json
{
  "messageId": 3,
  "kind": "dm",
  "fromAgent": "<agent1-id>",
  "toAgent": "<agent2-id>",
  "deliveryCount": 1
}
```

**Key verification:** Message created. The `triggerTurn: true` flag queues an agent run.

---

## Test 11: Verify Turn Was Triggered

Check that a run was created for the recipient agent.

```bash
# Check for recent runs on the project
curl -s "$BASE/admin/projects/$PROJECT/runs?limit=5" -H "$TOKEN" | \
  jq '.runs[] | {runId, kind, status, createdAt}'
```

**Expected:** A run with `kind: "agentchat.inbox"` should appear for the recipient.

**Note:** The run may take a moment to start. Sessions are created on-demand if the agent doesn't have one. If no run appears, check:
1. The project roster member exists and has `state: "active"`
2. CP logs for errors: `tail -20 ~/praesidium/var/logs/control-plane/cp.log | grep -i error`

---

## Test 12: Wait for Agent Response

Wait for the triggered run to complete and check for a response.

```bash
# Get the latest run ID
LATEST_RUN=$(curl -s "$BASE/admin/projects/$PROJECT/runs?limit=1" -H "$TOKEN" | jq -r '.runs[0].runId')
echo "LATEST_RUN=$LATEST_RUN"

# Wait for it to complete (timeout 60s)
curl -s "$BASE/admin/runs/$LATEST_RUN/wait?timeoutMs=60000" -H "$TOKEN" | jq '{status, finalState}'
```

**Expected:** Run completes with `status: "completed"`.

---

## Test 13: Verify Responses in Chat History

Check if the recipient agent sent response messages. When triggered, the agent should see:
- The broadcast (BROADCAST-ACK)
- The first DM (DM-ACK-1)
- The triggering DM (DM-ACK-2)

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/messages" -H "$TOKEN" | \
  jq '.messages | sort_by(.id) | .[] | {id, kind, fromAgent, toAgent, content}'
```

**Expected:** New messages from AGENT2 containing acknowledgments with the run ID:
- `BROADCAST-ACK-smoke-NNNN` - response to the broadcast
- `DM-ACK-1-smoke-NNNN` - response to the first DM
- `DM-ACK-2-smoke-NNNN` - response to the triggered DM

**Key verification:** The triggered turn resulted in the agent processing its full inbox and responding to all pending messages. The `$SMOKE_ID` in responses confirms they're from this test run.

---

## Test 14: Create a File Claim

Test the claims system for file coordination.

```bash
CLAIM_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"agent\": \"$AGENT1\",
    \"path\": \"test/smoke.txt\",
    \"scope\": \"exclusive\",
    \"note\": \"Smoke test claim\"
  }")
echo "$CLAIM_RESULT" | jq .
```

**Expected:**
```json
{
  "claim": {
    "agent": "<agent-id>",
    "path": "test/smoke.txt",
    "scope": "exclusive",
    "note": "Smoke test claim"
  },
  "messageId": ...
}
```

**Key verification:** Claim created and a `kind: "claim"` message was broadcast.

---

## Test 15: Verify Claim Exists

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/claims" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "claims": [
    {
      "agent": "<agent-id>",
      "path": "test/smoke.txt",
      "scope": "exclusive",
      "note": "Smoke test claim"
    }
  ]
}
```

---

## Test 16: Release the Claim

```bash
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"agent\": \"$AGENT1\",
    \"path\": \"test/smoke.txt\"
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

## Test 17: Verify Claim Removed

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/claims" -H "$TOKEN" | jq '.claims | length'
```

**Expected:** `0`

---

## Test 18: Test Message Validation

Attempt to send invalid messages.

```bash
# Empty content
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"kind\": \"chat\",
    \"fromAgent\": \"$AGENT1\",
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
    \"fromAgent\": \"$AGENT1\",
    \"content\": \"Test\"
  }" | jq .
```

**Expected:** `400 Bad Request` - invalid kind.

---

## Test 19: Verify All Messages in History

```bash
curl -s "$BASE/admin/projects/$PROJECT/agentchat/messages" -H "$TOKEN" | \
  jq '.messages | map({id, kind, from_agent, to_agent}) | length'
```

**Expected:** Multiple messages (broadcasts, DMs, claim, release).

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Agent sync | Project roster members synced to agentchat agents |
| Broadcast | Messages created without delivery rows |
| DM delivery | Delivery rows created for recipient |
| Turn triggering | `triggerTurn: true` queues `agentchat.inbox` run |
| Session creation | Sessions created on-demand if agent has none |
| Agent response | Triggered agent processes inbox and sends DM replies |
| Claims | Create, list, and release claims |
| Claim messages | Claim/release emit broadcast messages |
| Validation | Invalid messages rejected |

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

### "WRKQ database unavailable" or migration errors

The WRKQ DB may need migration:
```bash
wrkqadm migrate --db "$HOME/praesidium/var/db/wrkq.db"
```

### "CHECK constraint failed: backend_kind"

The project has missing or legacy session backend config. Update it:
```bash
curl -s -X PATCH "$BASE/admin/projects/$PROJECT" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"sessionBackend":{"kind":"asp","harness":"agent-sdk","model":"sonnet"}}' | jq .
```

### "Internal server error" on roster operations

Check the CP logs for details:
```bash
tail -50 ~/praesidium/var/logs/control-plane/cp.log | grep -i error
```

Common causes:
- Session backend not configured (see above)
- Database constraint violations

### Agentchat agents empty after sync

Agentchat syncs from **project rosters**, not work item rosters. Verify the project has a roster:
```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq '.roster.members | length'
```

If empty, you need to add members to the project roster first.

### "Agent not found" when sending messages

The `fromAgent` ID must exist in the agentchat agents table. Force sync and use a valid agent ID:
```bash
# Sync and list agents
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" -H "$TOKEN" -H 'Content-Type: application/json' -d '{}' | jq .
curl -s "$BASE/admin/projects/$PROJECT/agentchat/agents" -H "$TOKEN" | jq '.agents[] | .id'
```

### Services not responding

Check and restart the dev stack:
```bash
stackctl status dev
stackctl restart dev
```

### Agent runs complete but no response messages

The agent needs MOTD instructions to respond to DMs. Check `~/praesidium/AGENT_MOTD.md` includes the AGENTCHAT section with:
- API endpoints for sending DMs
- `ACTION: When triggered to process inbox, send a DM reply to each pending message.`

If MOTD was updated after the agent's session was created, you must create a fresh session:
```bash
# Clear the agent's sessionId in the roster (forces new session on next trigger)
sqlite3 ~/praesidium/var/state/control-plane/control-plane.db "
  UPDATE project_rosters
  SET roster_json = json_set(roster_json, '$.members[X].session.activeSessionId', null),
      updated_at = $(date +%s)000
  WHERE project_id = '$PROJECT'"

# Restart CP to pick up the roster change
stackctl restart dev

# Sync and trigger again
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/sync" -H "$TOKEN" -d '{}'
```

### Turn triggered but run fails with "gateway_disconnected"

This was fixed - agentchat runs now use `mode: "detached"` to bypass gateway checks. If you see this error, ensure you have the latest code and restart CP.

### Claims not working

Claims require valid path format:
- No absolute paths (`/etc/passwd` rejected)
- No path traversal (`../secret` rejected)
- Valid charset only

```bash
# This should fail validation
curl -s -X POST "$BASE/admin/projects/$PROJECT/agentchat/claims" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"agent": "test", "path": "../../../etc/passwd", "scope": "exclusive"}'
```

**Expected:** `400 Bad Request` - path validation failed.

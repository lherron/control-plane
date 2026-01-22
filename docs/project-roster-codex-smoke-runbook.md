# Project Roster Smoke Test Runbook (Codex)

Manual smoke test for project roster using Codex harness with gpt-5.2-codex model.

## Overview

This smoke test validates:
1. Creating "oracle-codex" role (separate from default "oracle")
2. Session continuity across multiple turns
3. Explicit role management (reviewer-codex)
4. Session clearing and rotation
5. Codex backend integration

**Backend Configuration:** `{"kind": "codex", "model": "gpt-5.2-codex"}`

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Confirm a project exists
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'
```

Set variables:
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="rex"  # adjust to your project
```

**Ensure project is configured for Codex:**
```bash
curl -s -X PATCH "$BASE/admin/projects/$PROJECT" \
  -H "$TOKEN" -H 'Content-Type: application/json' \
  -d '{"sessionBackend":{"kind":"codex","model":"gpt-5.2-codex"}}'
```

---

## Test 1: Verify Empty Roster State

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq .
```

**Expected:** Either `null` roster or empty members array if roster exists from prior tests.

---

## Test 2: Create oracle-codex Role

Create the "oracle-codex" role to avoid conflicts with other runbooks using "oracle":

```bash
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "persona": "oracle-codex",
    "agentTarget": "default",
    "state": "active"
  }' | jq '{created, member: .member | {roleName, persona, state}}'
```

**Expected:**
```json
{
  "created": true,
  "member": {"roleName": "oracle-codex", "persona": "oracle-codex", "state": "active"}
}
```

---

## Test 3: First Turn (Creates Session)

```bash
RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "What is 2+2? Reply with just the number.",
    "kind": "ask"
  }')
echo "$RESULT" | jq .

RUN_ID=$(echo "$RESULT" | jq -r '.runId')
SESSION_ID=$(echo "$RESULT" | jq -r '.sessionId')
MEMBER_ID=$(echo "$RESULT" | jq -r '.memberId')
echo "Run: $RUN_ID, Session: $SESSION_ID, Member: $MEMBER_ID"
```

**Expected:**
```json
{
  "runId": "...",
  "sessionId": "...",
  "status": "queued",
  "projectId": "rex",
  "roleName": "oracle-codex",
  "memberId": "...",
  "kind": "ask",
  "workspaceId": "rex"
}
```

---

## Test 4: Verify oracle-codex Member Details

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq '.roster.members[] | select(.roleName=="oracle-codex")'
```

**Expected:** Member with Codex backend:
```json
{
  "memberId": "<uuid>",
  "roleName": "oracle-codex",
  "persona": "oracle-codex",
  "agentTarget": "default",
  "model": null,
  "backendKind": "codex",
  "session": {
    "activeSessionId": "<session-id>",
    "priorSessionIds": []
  },
  "state": "active",
  "createdAt": <timestamp>,
  "createdBy": { "kind": "human" }
}
```

**Key fields:**
| Field | Description |
|-------|-------------|
| `memberId` | Unique identifier for this roster member |
| `roleName` | "oracle-codex" - distinct from default "oracle" |
| `persona` | Display name for the agent |
| `agentTarget` | ASP target to use for materialization |
| `model` | Model override (null = use project default gpt-5.2-codex) |
| `backendKind` | Backend type: `codex` for this runbook |
| `session.activeSessionId` | Current session bound to this member |
| `state` | `active` / `paused` / `retired` |

---

## Test 5: Wait for First Run

```bash
curl -s "$BASE/admin/runs/$RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq '{status, finalOutput}'
```

**Expected:** `status: "completed"`, output contains "4".

---

## Test 6: Session Continuity - Follow-up Turn

```bash
RESULT2=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "What was my previous question?",
    "kind": "ask"
  }')
echo "$RESULT2" | jq .

RUN_ID_2=$(echo "$RESULT2" | jq -r '.runId')
SESSION_ID_2=$(echo "$RESULT2" | jq -r '.sessionId')
echo "Session match: $([ "$SESSION_ID" = "$SESSION_ID_2" ] && echo 'YES' || echo 'NO')"
```

**Expected:** Same `sessionId` as Test 3 (session continuity).

---

## Test 7: Wait and Verify Context Preserved

```bash
curl -s "$BASE/admin/runs/$RUN_ID_2/wait?timeoutMs=60000" -H "$TOKEN" | jq '.finalOutput'
```

**Expected:** Response references "2+2" or the previous question.

---

## Test 8: Force New Session (policy: "new")

```bash
RESULT3=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "Hello! This is a fresh conversation.",
    "kind": "ask",
    "session": { "policy": "new" }
  }')
echo "$RESULT3" | jq .

SESSION_ID_3=$(echo "$RESULT3" | jq -r '.sessionId')
echo "New session (should differ): $([ "$SESSION_ID" != "$SESSION_ID_3" ] && echo 'YES - Different' || echo 'NO - Same!')"
```

**Expected:** Different `sessionId` than previous tests.

---

## Test 9: Verify Prior Session Rotated

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.roster.members[] | select(.roleName=="oracle-codex") | .session'
```

**Expected:** `activeSessionId` is the new session, `priorSessionIds` contains the old session.

---

## Test 10: Clear Session Endpoint

```bash
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex/session" \
  -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "roleName": "oracle-codex",
  "memberId": "...",
  "cleared": true,
  "previousSessionId": "..."
}
```

---

## Test 11: Verify Session Cleared

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.roster.members[] | select(.roleName=="oracle-codex") | .session.activeSessionId'
```

**Expected:** `null`

---

## Test 12: Upsert Custom Role

```bash
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "persona": "reviewer-codex",
    "agentTarget": "reviewer",
    "model": "gpt-5.2-codex",
    "state": "active"
  }' | jq '{created, member: .member | {roleName, persona, model}}'
```

**Expected:**
```json
{
  "created": true,
  "member": {"roleName": "reviewer-codex", "persona": "reviewer-codex", "model": "gpt-5.2-codex"}
}
```

---

## Test 13: Direct Turn Endpoint

```bash
TURN_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "Say hello briefly.",
    "kind": "review"
  }')
echo "$TURN_RESULT" | jq .

TURN_RUN_ID=$(echo "$TURN_RESULT" | jq -r '.runId')
```

**Expected:** Returns `runId`, `sessionId`, `roleName: "reviewer-codex"`, `kind: "review"`.

---

## Test 14: Verify Roster View

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.view.members | map({roleName, state, sessionStatus: .session.sessionStatus})'
```

**Expected:** Two members (oracle-codex, reviewer-codex) with session status.

---

## Test 15: Ask Non-Active Role (Error Case)

```bash
# First pause the reviewer-codex
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "paused"}' | jq '.member.state'

# Try to ask - should fail
curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"prompt": "Hello"}' | jq .
```

**Expected:** 400 error - member not active.

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Create oracle-codex | Upsert creates role with name "oracle-codex" |
| First turn | `/turn` creates session for oracle-codex |
| Session binding | Session ID returned and bound to member |
| Session continuity | Same session reused across turns (resume-or-new) |
| Context preserved | Follow-up questions have conversation history |
| Policy: new | Forces new session, rotates prior to `priorSessionIds` |
| Session clear | Clears `activeSessionId`, preserves in `priorSessionIds` |
| Role upsert | Creates reviewer-codex role |
| Direct turn | `/turn` endpoint works for specific roles |
| Roster view | Returns member status + session info |
| State enforcement | Paused members reject turns |

---

## Cleanup

```bash
# Reactivate reviewer-codex if paused
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "active"}' > /dev/null

# Optional: Clear sessions
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex/session" -H "$TOKEN" > /dev/null
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex/session" -H "$TOKEN" > /dev/null

# Optional: Remove test roles entirely
# curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/oracle-codex" -H "$TOKEN" > /dev/null
# curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/reviewer-codex" -H "$TOKEN" > /dev/null
```

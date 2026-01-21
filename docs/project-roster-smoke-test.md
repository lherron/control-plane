# Project Roster Smoke Test Runbook

Manual smoke test for project roster and "Ask Project" API functionality.

## Overview

This smoke test validates:
1. Roster auto-creation on first ask
2. Session continuity across multiple asks
3. Explicit role management
4. Session clearing and rotation
5. Model override behavior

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

---

## Test 1: Verify Empty Roster State

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq .
```

**Expected:** Either `null` roster or empty members array if roster exists from prior tests.

---

## Test 2: Ask Project (Auto-Creates Roster + Oracle)

```bash
RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/ask" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "What is 2+2? Reply with just the number."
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
  "roleName": "oracle",
  "memberId": "...",
  "kind": "ask",
  "workspaceId": "rex"
}
```

---

## Test 3: Verify Roster Created with Oracle

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | jq '.roster.members | map({roleName, persona, state})'
```

**Expected:**
```json
[{"roleName": "oracle", "persona": "oracle", "state": "active"}]
```

---

## Test 4: Wait for First Run

```bash
curl -s "$BASE/admin/runs/$RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq '{status, finalOutput}'
```

**Expected:** `status: "completed"`, output contains "4".

---

## Test 5: Session Continuity - Follow-up Ask

```bash
RESULT2=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/ask" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "What was my previous question?"
  }')
echo "$RESULT2" | jq .

RUN_ID_2=$(echo "$RESULT2" | jq -r '.runId')
SESSION_ID_2=$(echo "$RESULT2" | jq -r '.sessionId')
echo "Session match: $([ "$SESSION_ID" = "$SESSION_ID_2" ] && echo 'YES' || echo 'NO')"
```

**Expected:** Same `sessionId` as Test 2 (session continuity).

---

## Test 6: Wait and Verify Context Preserved

```bash
curl -s "$BASE/admin/runs/$RUN_ID_2/wait?timeoutMs=60000" -H "$TOKEN" | jq '.finalOutput'
```

**Expected:** Response references "2+2" or the previous question.

---

## Test 7: Force New Session (policy: "new")

```bash
RESULT3=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/ask" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "Hello! This is a fresh conversation.",
    "session": { "policy": "new" }
  }')
echo "$RESULT3" | jq .

SESSION_ID_3=$(echo "$RESULT3" | jq -r '.sessionId')
echo "New session (should differ): $([ "$SESSION_ID" != "$SESSION_ID_3" ] && echo 'YES - Different' || echo 'NO - Same!')"
```

**Expected:** Different `sessionId` than previous tests.

---

## Test 8: Verify Prior Session Rotated

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.roster.members[] | select(.roleName=="oracle") | .session'
```

**Expected:** `activeSessionId` is the new session, `priorSessionIds` contains the old session.

---

## Test 9: Clear Session Endpoint

```bash
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/oracle/session" \
  -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "roleName": "oracle",
  "memberId": "...",
  "cleared": true,
  "previousSessionId": "..."
}
```

---

## Test 10: Verify Session Cleared

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.roster.members[] | select(.roleName=="oracle") | .session.activeSessionId'
```

**Expected:** `null`

---

## Test 11: Upsert Custom Role

```bash
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "persona": "Code Reviewer",
    "agentTarget": "reviewer",
    "model": "sonnet",
    "state": "active"
  }' | jq '{created, member: .member | {roleName, persona, model}}'
```

**Expected:**
```json
{
  "created": true,
  "member": {"roleName": "reviewer", "persona": "Code Reviewer", "model": "sonnet"}
}
```

---

## Test 12: Direct Turn Endpoint

```bash
TURN_RESULT=$(curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/reviewer/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "Say hello briefly.",
    "kind": "review"
  }')
echo "$TURN_RESULT" | jq .

TURN_RUN_ID=$(echo "$TURN_RESULT" | jq -r '.runId')
```

**Expected:** Returns `runId`, `sessionId`, `roleName: "reviewer"`, `kind: "review"`.

---

## Test 13: Verify Roster View

```bash
curl -s "$BASE/admin/projects/$PROJECT/roster" -H "$TOKEN" | \
  jq '.view.members | map({roleName, state, sessionStatus: .session.sessionStatus})'
```

**Expected:** Two members (oracle, reviewer) with session status.

---

## Test 14: Ask Non-Active Role (Error Case)

```bash
# First pause the reviewer
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "paused"}' | jq '.member.state'

# Try to ask - should fail
curl -s -X POST "$BASE/admin/projects/$PROJECT/roster/roles/reviewer/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"prompt": "Hello"}' | jq .
```

**Expected:** 400 error - member not active.

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Auto-create | `/ask` creates roster + oracle member automatically |
| Session binding | Session ID returned and bound to member |
| Session continuity | Same session reused across asks (resume-or-new) |
| Context preserved | Follow-up questions have conversation history |
| Policy: new | Forces new session, rotates prior to `priorSessionIds` |
| Session clear | Clears `activeSessionId`, preserves in `priorSessionIds` |
| Role upsert | Creates/updates role with custom config |
| Direct turn | `/turn` endpoint works for specific roles |
| Roster view | Returns member status + session info |
| State enforcement | Paused members reject turns |

---

## Cleanup

```bash
# Reactivate reviewer if paused
curl -s -X PUT "$BASE/admin/projects/$PROJECT/roster/roles/reviewer" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"state": "active"}' > /dev/null

# Optional: Clear sessions
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/oracle/session" -H "$TOKEN" > /dev/null
curl -s -X DELETE "$BASE/admin/projects/$PROJECT/roster/roles/reviewer/session" -H "$TOKEN" > /dev/null
```

# Session Smoke Test Runbook

Manual smoke test for control-plane session functionality.

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Confirm a project exists
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'
```

Set variables for the test:
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="rex"  # adjust to your project
```

---

## Test 1: Establish Baseline

List existing sessions to know the starting state.

```bash
curl -s "$BASE/admin/sessions?projectId=$PROJECT" -H "$TOKEN" | jq 'length'
```

**Expected:** A number (could be 0).

---

## Test 2: Start a New Run (Creates Session)

```bash
curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"What is 2+2? Answer with just the number.\",
    \"session\": {
      \"policy\": \"new\",
      \"name\": \"Smoke Test Session\"
    }
  }" | jq .
```

**Expected:**
```json
{ "runId": "...", "sessionId": "...", "status": "queued" }
```

**Capture the values:**
```bash
RUN_ID="<paste-runId>"
SESSION_ID="<paste-sessionId>"
```

---

## Test 3: Connect SSE Stream

In a **separate terminal**, connect to the event stream:

```bash
curl -N "$BASE/admin/sessions/$SESSION_ID/events/stream" \
  -H "$TOKEN" \
  -H 'Accept: text/event-stream'
```

**Expected:** Events stream as the run progresses (tool calls, content, completion).

---

## Test 4: Verify Session Created

```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "sessionId": "...",
  "projectId": "rex",
  "backendKind": "agent-sdk-session",
  "name": "Smoke Test Session",
  "source": { "kind": "batch" },
  "createdAt": ...
}
```

---

## Test 5: Wait for Run Completion

```bash
curl -s "$BASE/admin/runs/$RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "status": "completed",
  "completedAt": ...,
  "finalOutput": "4"
}
```

---

## Test 6: List Runs for Session

```bash
curl -s "$BASE/admin/sessions/$SESSION_ID/runs" -H "$TOKEN" | jq '.runs | length'
```

**Expected:** `1`

---

## Test 7: Resume Session with Follow-up

```bash
curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"What was my previous question?\",
    \"session\": {
      \"policy\": \"resume\",
      \"sessionId\": \"$SESSION_ID\"
    }
  }" | jq .
```

**Expected:** Same `sessionId`, new `runId`.

```bash
RUN_ID_2="<paste-new-runId>"
```

---

## Test 8: Wait for Second Run

```bash
curl -s "$BASE/admin/runs/$RUN_ID_2/wait?timeoutMs=60000" -H "$TOKEN" | jq .
```

**Expected:** Response references "2+2" or the previous question, proving context was maintained.

---

## Test 9: Verify Run Count Increased

```bash
curl -s "$BASE/admin/sessions/$SESSION_ID/runs" -H "$TOKEN" | jq '.runs | length'
```

**Expected:** `2`

---

## Test 10: Fetch Session Events

```bash
curl -s "$BASE/admin/sessions/$SESSION_ID/events" -H "$TOKEN" | jq '.events | length'
```

**Expected:** Multiple events from both runs.

---

## Test 11: Resume While Running (Negative Test)

Start a long-running prompt:

```bash
curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"Count slowly from 1 to 20, one number per line.\",
    \"session\": {
      \"policy\": \"resume\",
      \"sessionId\": \"$SESSION_ID\"
    }
  }" | jq .
```

Immediately try to resume again:

```bash
curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"Hello\",
    \"session\": {
      \"policy\": \"resume\",
      \"sessionId\": \"$SESSION_ID\"
    }
  }" | jq .
```

**Expected:**
```json
{ "error": "session cannot be resumed until last run is completed" }
```

---

## Test 12: Resume After Cancel (Negative Test)

Start a run and cancel it:

```bash
# Start run
RESULT=$(curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"Write a very long essay about clouds.\",
    \"session\": { \"policy\": \"new\", \"name\": \"Cancel Test\" }
  }")
echo "$RESULT" | jq .

CANCEL_RUN_ID=$(echo "$RESULT" | jq -r .runId)
CANCEL_SESSION_ID=$(echo "$RESULT" | jq -r .sessionId)

# Cancel it
curl -s -X POST "$BASE/admin/runs/$CANCEL_RUN_ID/cancel" -H "$TOKEN" | jq .
```

Try to resume the cancelled session:

```bash
curl -s -X POST "$BASE/admin/runs" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"prompt\": \"Hello\",
    \"session\": {
      \"policy\": \"resume\",
      \"sessionId\": \"$CANCEL_SESSION_ID\"
    }
  }" | jq .
```

**Expected:**
```json
{ "error": "session cannot be resumed until last run is completed" }
```

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Session creation | New session created with correct metadata |
| SSE streaming | Events flow in real-time during run |
| Run completion | Wait endpoint returns completed status with output |
| Session resume | Context maintained across runs |
| Run history | Runs accumulate correctly per session |
| Resume blocking | Cannot resume while run in progress |
| Cancel handling | Cannot resume after cancelled run |

---

## Cleanup

Sessions persist until manually cleaned or CP restart. No cleanup required for smoke testing.

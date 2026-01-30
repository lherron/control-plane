# Terminal Launch (Tmux + Ghostty) Smoke Test Runbook

Manual smoke test for `/api/terminal/launch` with CP session bindings, tmux hosting, and Ghostty surface attach.

## Overview

This runbook validates:
1. CP session creation on terminal launch
2. Run + session linkage (`runId`, `sessionId`)
3. tmux-hosted harness process (pane created + bound)
4. Ghostty surface binding (active runtime attachments)
5. Conflict behavior when resuming an already-active session

## Prerequisites

### 1) Verify CP is running

```bash
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .
```

### 2) Verify Ghostty + ghostmux

```bash
# Ghostty API availability via CP
curl -s 'http://127.0.0.1:18420/api/terminal/status' -H 'x-cp-token: dev' | jq .

# Ghostmux CLI
ghostmux status
ghostmux list-surfaces --json | jq .
```

If Ghostty is not running, open ScriptableGhostty or run:
```bash
open -a ScriptableGhostty
```

### 3) Verify tmux

```bash
tmux -V
```

### 4) Confirm a project exists

```bash
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'
```

## Set Variables

```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="rex"  # adjust to your project
SMOKE_ID="tmux-smoke-$(date +%s)"
echo "SMOKE_ID=$SMOKE_ID"
```

Pick a visible Ghostty surface to parent new tabs (avoid `title: "👻"` or null rows/columns):
```bash
PARENT_SURFACE_ID=$(curl -s "$BASE/api/terminal/list" -H "$TOKEN" | \
  jq -r '.terminals[] | select(.rows != null) | .id' | head -n 1)
echo "PARENT_SURFACE_ID=$PARENT_SURFACE_ID"
```

---

## Test 1: Launch a New tmux-hosted Turn

This creates a **new CP session**, **new run**, **tmux pane**, and **Ghostty surface** in one call.

```bash
LAUNCH_JSON=$(curl -s -X POST "$BASE/api/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"cpSession\": { \"policy\": \"new\", \"name\": \"${SMOKE_ID}\" },
    \"prompt\": \"${SMOKE_ID}: hello from terminal launch\",
    \"tool\": { \"kind\": \"claude\" },
    \"hosting\": {
      \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" }, \"panePolicy\": \"new\" }
    },
    \"location\": \"tab\",
    \"parentSurfaceId\": \"${PARENT_SURFACE_ID}\",
    \"keepOpen\": true
  }")

echo "$LAUNCH_JSON" | jq .
```

**If you need deterministic output validation**, use the shell fallback (recommended for smoke):
```bash
LAUNCH_JSON=$(curl -s -X POST "$BASE/api/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"cpSession\": { \"policy\": \"new\", \"name\": \"${SMOKE_ID}\" },
    \"tool\": { \"kind\": \"shell\", \"command\": \"echo ${SMOKE_ID}; sleep 2\" },
    \"hosting\": {
      \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" }, \"panePolicy\": \"new\" }
    },
    \"location\": \"tab\",
    \"parentSurfaceId\": \"${PARENT_SURFACE_ID}\",
    \"keepOpen\": true
  }")

echo "$LAUNCH_JSON" | jq .
```

**Expected response fields:**
```json
{
  "success": true,
  "sessionId": "...",
  "runId": "...",
  "harnessProcessId": "...",
  "tmuxPane": { "execTarget": { "kind": "local" }, "paneId": "%42" },
  "ghosttySurfaceId": "...",
  "terminalId": "..."
}
```

Capture IDs:
```bash
SESSION_ID=$(echo "$LAUNCH_JSON" | jq -r '.sessionId')
RUN_ID=$(echo "$LAUNCH_JSON" | jq -r '.runId')
HARNESS_PROCESS_ID=$(echo "$LAUNCH_JSON" | jq -r '.harnessProcessId')
TMUX_PANE_ID=$(echo "$LAUNCH_JSON" | jq -r '.tmuxPane.paneId')
SURFACE_ID=$(echo "$LAUNCH_JSON" | jq -r '.ghosttySurfaceId')
echo "Session=$SESSION_ID Run=$RUN_ID Harness=$HARNESS_PROCESS_ID Tmux=$TMUX_PANE_ID Surface=$SURFACE_ID"
```

---

## Test 2: Verify Session Runtime Bindings

```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq .
```

**Expected:** `active` contains `harnessProcessId`, `tmuxPane`, and `ghosttySurfaceId`.

---

## Test 3: Capture Surface Output and Validate Tool Execution

Capture the Ghostty surface output and confirm the tool ran.

```bash
# Give the process a moment to emit output
sleep 2

# Capture scrollback from the Ghostty surface
curl -s "$BASE/api/terminal/screen/$SURFACE_ID" -H "$TOKEN" | jq -r '.contents' \
  | tee /tmp/terminal-launch-smoke.txt

# Validate expected output (shell fallback should include SMOKE_ID)
grep -F "$SMOKE_ID" /tmp/terminal-launch-smoke.txt
```

**Expected:** The SMOKE_ID string appears in the captured output.

If you used `tool.kind: "claude"` or `tool.kind: "codex"` instead of `shell`, confirm the prompt appears in output:
```bash
grep -F "${SMOKE_ID}: hello from terminal launch" /tmp/terminal-launch-smoke.txt
```

If the surface capture is empty, fall back to tmux capture for verification:
```bash
tmux capture-pane -pt "$TMUX_PANE_ID" -S -200 -E -1 | cat -v | tee /tmp/terminal-launch-smoke-tmux.txt
grep -F "$SMOKE_ID" /tmp/terminal-launch-smoke-tmux.txt
```

---

## Test 4: Verify Runtime Events (Optional)

In a separate terminal:
```bash
curl -N "$BASE/sessions/$SESSION_ID/events/stream" -H "$TOKEN"
```

**Expected:** `harness_process_started`, `tmux_pane_bound`, and `ghostty_surface_bound` events.

---

## Test 5: Conflict Behavior on Resume

Resuming an already-active session with a new tmux pane should return **409**.

```bash
curl -s -X POST "$BASE/api/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"cpSession\": { \"policy\": \"resume\", \"sessionId\": \"$SESSION_ID\" },
    \"prompt\": \"${SMOKE_ID}: resume attempt\",
    \"tool\": { \"kind\": \"claude\" },
    \"hosting\": { \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" } } }
  }" | jq .
```

**Expected:** `error: "session already has active bindings"` plus `active` IDs.

---

## Cleanup

Close the Ghostty surface and tmux session if needed:

```bash
# Close Ghostty surface
ghostmux kill-surface "$SURFACE_ID" --force

# Kill tmux session
tmux kill-session -t "cp_${SESSION_ID}"
```

Re-check session to confirm bindings have cleared (optional):
```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq '.active'
```

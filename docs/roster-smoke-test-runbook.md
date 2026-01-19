# Roster Smoke Test Runbook

Manual smoke test for control-plane roster functionality, including role assignment, skill loading via ASP targets, and coordinator runs.

## Prerequisites

```bash
# Verify CP is running
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .

# Confirm a project exists
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'

# Confirm WRKQ is configured
curl -s 'http://127.0.0.1:18420/admin/wrkq/projects' -H 'x-cp-token: dev' | jq .
```

Set variables for the test:
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="control-plane"
WRKQ_PROJECT_ROOT="rex-control-plane"
WRKQ_DB="$HOME/.control-plane/projects-wrkq.db"
```

### ASP Target Setup

**IMPORTANT:** ASP targets must be defined and installed in the project's root directory.

1. Verify project uses correct backend kind:
```bash
curl -s "$BASE/admin/projects/$PROJECT" -H "$TOKEN" | jq '.sessionBackend'
```

**Required format:**
```json
{
  "kind": "asp",
  "harness": "agent-sdk",
  "model": "opus-4-5"
}
```

If using legacy `kind: "agent-sdk"`, update the project:
```bash
curl -s -X PATCH "$BASE/admin/projects/$PROJECT" \
  -H "$TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sessionBackend":{"kind":"asp","harness":"agent-sdk","model":"opus-4-5"}}'
```

2. Verify ASP targets exist in project directory:
```bash
cat ~/praesidium/control-plane/asp-targets.toml | grep -A2 "targets.hannibal"
```

**Required targets:** `hannibal`, `coordinator`, `implementer`, `reviewer`, `tester`, `triager`

Example target with persona skills:
```toml
[targets.hannibal]
description = "Coordinator persona (hannibal)"
compose = ["space:hannibal@dev", "space:defaults@stable"]
```

3. Install/materialize targets:
```bash
cd ~/praesidium/control-plane
bun run ~/praesidium/agent-spaces/packages/cli/bin/asp.js install
```

## Important Notes

### Role Definitions and ASP Targets

Each role has a default `aspTarget` that determines which skills are loaded:

| Role | ASP Target | Model | Capabilities |
|------|-----------|-------|--------------|
| coordinator | coordinator | sonnet | read repo, comment only, can spawn roles |
| triager | triager | sonnet | read repo, state transitions |
| implementer | implementer | opus | write repo, state transitions |
| reviewer | reviewer | sonnet | read repo, comment only |
| tester | tester | sonnet | read repo, comment only |

### Roster Member Configuration

Roster members can override defaults via:
- `persona` - Agent persona identifier (e.g., "hannibal", "faceman")
- `agentTarget` - ASP target name that loads specific skills
- `model` - Model to use (haiku, sonnet, opus, opus-4-5)
- `backendKind` - Backend type (asp, mock, playback)

### Session Binding

- Each roster member tracks `activeSessionId` and `priorSessionIds`
- Sessions store `aspTargetName` in backend config for skill loading
- Turn execution auto-creates or resumes sessions based on policy

---

## Test 1: Create Test Work Item

Create a WRKQ task and work item for roster testing.

```bash
TASK_SLUG="roster-smoke-$(date +%s)"
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq touch inbox/$TASK_SLUG \
  -t "Roster Smoke Test" \
  -d "Test task for roster coordination smoke test" \
  --state draft \
  --db "$WRKQ_DB"

TASK_INFO=$(WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq cat --json inbox/$TASK_SLUG --db "$WRKQ_DB")
TASK_UUID=$(echo "$TASK_INFO" | jq -r '.[0].uuid')
echo "Task UUID: $TASK_UUID"
```

Create work item:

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
    \"allowedRoles\": [\"coordinator\", \"triager\", \"implementer\", \"reviewer\", \"tester\"]
  }")
echo "$RESULT" | jq .
WORK_ITEM_ID=$(echo "$RESULT" | jq -r '.workItem.workItemId')
echo "Work Item ID: $WORK_ITEM_ID"
```

**Expected:** Work item created with all roles enabled.

---

## Test 2: Verify Empty Roster

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "roster": null,
  "view": { "members": [] }
}
```

---

## Test 3: Ensure Coordinator with Default Settings

Initialize roster with default coordinator (hannibal persona):

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/ensure-coordinator" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' | jq .
```

**Expected:**
```json
{
  "roster": {
    "v": 1,
    "rev": 1,
    "coordinatorMemberId": "...",
    "members": [{
      "memberId": "...",
      "roleName": "coordinator",
      "persona": "hannibal",
      "agentTarget": "hannibal",
      "session": { "activeSessionId": "..." },
      "state": "active",
      "createdBy": { "kind": "system", "name": "trigger" }
    }],
    "createdAt": ...,
    "updatedAt": ...
  },
  "member": { ... },
  "sessionId": "...",
  "workItem": { ... }
}
```

**Capture values:**
```bash
COORDINATOR_MEMBER_ID="<paste-memberId>"
COORDINATOR_SESSION_ID="<paste-sessionId>"
```

---

## Test 4: Verify Session Has ASP Target

Check that the session was created with the correct ASP target for skill loading:

```bash
curl -s "$BASE/admin/sessions/$COORDINATOR_SESSION_ID" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "sessionId": "...",
  "projectId": "control-plane",
  "backendKind": "asp",
  "name": "hannibal (coordinator)",
  "workItemId": "...",
  "roleName": "coordinator",
  "backend": {
    "config": {
      "aspTargetName": "hannibal"
    }
  }
}
```

**Key verification:** The `aspTargetName` should match the member's `agentTarget`, which determines which skills are loaded.

---

## Test 5: Idempotent Coordinator Ensure

Call ensure-coordinator again - should return existing member:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/ensure-coordinator" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' | jq .
```

**Expected:**
- Same `memberId` as before
- Same `sessionId` as before
- No `workItem` field (nothing changed)
- `roster.rev` unchanged

---

## Test 6: Verify Roster View

Get the enriched roster view with session/run status:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "roster": {
    "v": 1,
    "rev": 1,
    "coordinatorMemberId": "...",
    "members": [...]
  },
  "view": {
    "members": [{
      "memberId": "...",
      "roleName": "coordinator",
      "persona": "hannibal",
      "agentTarget": "hannibal",
      "state": "active",
      "session": {
        "activeSessionId": "...",
        "sessionStatus": "active",
        "lastActivityAt": ...
      },
      "run": {
        "activeRunId": null,
        "activeRunStatus": null,
        "lastCompletedRunId": null,
        "lastOutcome": null,
        "awaitingPermission": false
      }
    }]
  }
}
```

---

## Test 7: Add Implementer with Custom ASP Target

Create an implementer member with a different persona/target:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "implementer",
    "persona": "faceman",
    "agentTarget": "implementer",
    "model": "opus-4-5"
  }' | jq .
```

**Expected:**
```json
{
  "roster": {
    "rev": 2,
    "members": [
      { "roleName": "coordinator", ... },
      {
        "memberId": "...",
        "roleName": "implementer",
        "persona": "faceman",
        "agentTarget": "implementer",
        "model": "opus-4-5",
        "session": { "activeSessionId": null },
        "state": "active"
      }
    ]
  },
  "member": { ... },
  "workItem": { ... }
}
```

**Capture implementer ID:**
```bash
IMPLEMENTER_MEMBER_ID="<paste-memberId>"
```

---

## Test 8: Verify Events Emitted

Check that roster changes emitted coordination events:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/events" -H "$TOKEN" | jq '.events[] | {type, payload}'
```

**Expected events:**
- `roster_initialized` - First roster creation
- `roster_member_added` - Coordinator added
- `roster_coordinator_changed` - Coordinator set
- `roster_member_session_bound` - Coordinator session bound
- `roster_member_added` - Implementer added

---

## Test 9: Run Coordinator Turn (ASP Backend)

Execute a turn for the coordinator using the real ASP backend (session created in Test 3 uses ASP by default):

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$COORDINATOR_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "coord",
    "prompt": "Acknowledge receipt of this task. Reply briefly with ACKNOWLEDGED and nothing else."
  }' | jq .
```

**Expected:**
```json
{
  "runId": "...",
  "sessionId": "...",
  "status": "injecting",
  "workItemId": "...",
  "roleName": "coordinator",
  "kind": "coord",
  "workspaceId": "...",
  "role": {
    "roleName": "coordinator",
    "allowedRunKinds": ["coord"],
    "lockRequirements": []
  }
}
```

**Capture run ID:**
```bash
COORD_RUN_ID="<paste-runId>"
```

---

## Test 10: Wait for Coordinator Run Completion

```bash
curl -s "$BASE/admin/runs/$COORD_RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq .
```

**Expected:**
```json
{
  "status": "completed",
  "completedAt": ...,
  "finalOutput": "..."
}
```

---

## Test 11: Validate Coordinator Skill Loaded

Ask the coordinator to list its available skills:

```bash
RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$COORDINATOR_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"coord","prompt":"List your available skills. Be brief."}')
SKILL_RUN_ID=$(echo "$RESULT" | jq -r '.runId')
curl -s "$BASE/admin/runs/$SKILL_RUN_ID/wait?timeoutMs=120000" -H "$TOKEN" | jq '{status, finalOutput}'
```

**Expected:**
```json
{
  "status": "completed",
  "finalOutput": "I have access to one skill:\n\n- **hannibal:coordination** - Deep expertise on coordinating multi-agent teams..."
}
```

Also verify session ASP target binding:

```bash
curl -s "$BASE/admin/sessions/$COORDINATOR_SESSION_ID" -H "$TOKEN" | jq '{name, roleName, "aspTarget": .backend.config.aspTargetName}'
```

**Expected:**
```json
{
  "name": "hannibal (coordinator)",
  "roleName": "coordinator",
  "aspTarget": "hannibal"
}
```

**Key verification:** The agent reports having the `hannibal:coordination` skill, confirming the `space:hannibal@dev` was loaded via the ASP target.

---

## Test 12: Verify Run Attached to Work Item

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/runs" -H "$TOKEN" | jq '.runs[] | {runId, roleName, kind, status}'
```

**Expected:** At least one run with `roleName: "coordinator"` and `kind: "coord"`.

---

## Test 13: Verify Role-Kind Validation for Roster Members

Try to run implementer with invalid kind (coord is only for coordinator):

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "coord",
    "prompt": "This should fail"
  }' | jq .
```

**Expected:** `400 Bad Request` - implementer cannot perform `coord` kind.

---

## Test 14: Run Implementer Turn with New Session

Run implementer with `implement` kind (creates new session since none bound):

```bash
IMPL_RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "implement",
    "prompt": "Say hello. Under 10 words."
  }')
echo "$IMPL_RESULT" | jq .
IMPL_RUN_ID=$(echo "$IMPL_RESULT" | jq -r '.runId')
IMPL_SESSION_ID=$(echo "$IMPL_RESULT" | jq -r '.sessionId')
```

**Expected:**
```json
{
  "runId": "...",
  "sessionId": "...",
  "status": "injecting",
  "roleName": "implementer",
  "kind": "implement",
  "role": {
    "roleName": "implementer",
    "allowedRunKinds": ["implement", "fix", "refactor"],
    "lockRequirements": [{"resource": "repo_write", "mode": "exclusive"}]
  }
}
```

---

## Test 15: Verify Implementer Session ASP Target

```bash
curl -s "$BASE/admin/sessions/$IMPL_SESSION_ID" -H "$TOKEN" | jq '{name, roleName, backend}'
```

**Expected:**
```json
{
  "name": "faceman (implementer)",
  "roleName": "implementer",
  "backend": {
    "config": {
      "aspTargetName": "implementer"
    }
  }
}
```

**Key verification:** The `aspTargetName` is "implementer" (from `agentTarget`), ensuring the implementer skills are loaded.

---

## Test 16: Verify Roster View Shows Active Run

While run is in progress:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq '.view.members[] | select(.roleName == "implementer") | .run'
```

**Expected (while running):**
```json
{
  "activeRunId": "...",
  "activeRunStatus": "running",
  "lastCompletedRunId": null,
  "lastOutcome": null,
  "awaitingPermission": false
}
```

Wait for completion:

```bash
curl -s "$BASE/admin/runs/$IMPL_RUN_ID/wait?timeoutMs=60000" -H "$TOKEN" | jq .
```

Check view again:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq '.view.members[] | select(.roleName == "implementer") | .run'
```

**Expected (after completion):**
```json
{
  "activeRunId": null,
  "activeRunStatus": null,
  "lastCompletedRunId": "...",
  "lastOutcome": "completed",
  "awaitingPermission": false
}
```

---

## Test 17: Session Resume for Roster Member

Run another implementer turn - should resume existing session:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "implement",
    "prompt": "What was my previous message?"
  }' | jq '{sessionId, status}'
```

**Expected:** Same `sessionId` as before (session resumed).

---

## Test 18: Force New Session

Request a new session explicitly:

```bash
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$IMPLEMENTER_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "implement",
    "prompt": "Hello fresh session",
    "session": {
      "policy": "new"
    }
  }' | jq '{sessionId, status}'
```

**Expected:** Different `sessionId` (new session created).

---

## Test 19: Verify Prior Sessions Tracked

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq '.roster.members[] | select(.roleName == "implementer") | .session'
```

**Expected:**
```json
{
  "activeSessionId": "...",
  "priorSessionIds": ["<previous-session-id>"]
}
```

---

## Test 20: Add Reviewer and Tester Members

```bash
# Add reviewer
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "reviewer",
    "persona": "murdock"
  }' | jq '.member | {memberId, roleName, persona, agentTarget}'

# Add tester
curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "roleName": "tester",
    "persona": "ba"
  }' | jq '.member | {memberId, roleName, persona, agentTarget}'
```

**Expected:**
- Reviewer: `agentTarget` defaults to `roleName` ("reviewer")
- Tester: `agentTarget` defaults to `roleName` ("tester")

---

## Test 21: Full Roster Inventory

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/roster" -H "$TOKEN" | jq '.roster.members | map({roleName, persona, agentTarget, state})'
```

**Expected:**
```json
[
  { "roleName": "coordinator", "persona": "hannibal", "agentTarget": "hannibal", "state": "active" },
  { "roleName": "implementer", "persona": "faceman", "agentTarget": "implementer", "state": "active" },
  { "roleName": "reviewer", "persona": "murdock", "agentTarget": "reviewer", "state": "active" },
  { "roleName": "tester", "persona": "ba", "agentTarget": "tester", "state": "active" }
]
```

---

## Test 22: Coordinator Delegation Run

Run coordinator turn against real Claude (ASP backend):

```bash
REAL_RESULT=$(curl -s -X POST "$BASE/admin/work-items/$WORK_ITEM_ID/roster/members/$COORDINATOR_MEMBER_ID/turn" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "kind": "coord",
    "prompt": "You are coordinating a smoke test. List the roster members you would delegate to and what each would do. Be brief (under 50 words)."
  }')
echo "$REAL_RESULT" | jq .
REAL_RUN_ID=$(echo "$REAL_RESULT" | jq -r '.runId')
```

Wait and verify output:

```bash
curl -s "$BASE/admin/runs/$REAL_RUN_ID/wait?timeoutMs=120000" -H "$TOKEN" | jq .
```

**Expected:**
- `status: "completed"`
- `finalOutput` contains response mentioning coordination/delegation

---

## Test 23: Verify Run Events Bridged to Work Item

Check that run completion events are captured:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/events" -H "$TOKEN" | jq '.events[] | select(.type | startswith("run_")) | {type, payload}'
```

**Expected:** Events like `run_completed` or `run_failed` with `runId`, `memberId`, `roleName`, `kind`.

---

## Test 24: Work Item Sessions by Role

List all sessions created for this work item:

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/sessions" -H "$TOKEN" | jq '.byRole'
```

**Expected:** Sessions grouped by role showing coordinator and implementer sessions.

---

## Test 25: Get Latest Session for Role

```bash
curl -s "$BASE/admin/work-items/$WORK_ITEM_ID/sessions/by-role/implementer?select=latest" -H "$TOKEN" | jq '{sessionId, name, resumeCommand}'
```

**Expected:**
```json
{
  "sessionId": "...",
  "name": "faceman (implementer)",
  "resumeCommand": "claude --resume ..."
}
```

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Roster initialization | Empty roster before ensure-coordinator |
| Coordinator setup | Default persona/target applied, session created |
| ASP target binding | Session stores `aspTargetName` for skill loading |
| Idempotent ensure | Repeated calls return same member/session |
| Roster view | Enriched view shows session/run status |
| Member creation | Custom persona/target/model respected |
| Event emission | All roster changes emit coordination events |
| Coordinator skill validation | Agent reports `hannibal:coordination` skill available |
| Turn execution | Runs created with correct role/kind binding |
| Role-kind validation | Invalid combinations rejected |
| Session resume | Turn resumes existing session by default |
| New session policy | Explicit `policy: "new"` creates fresh session |
| Prior sessions | Old session IDs tracked in roster |
| Coordinator delegation | Coordinator executes against Claude successfully |
| Run event bridging | Completion events flow to work item event log |
| Sessions by role | Work item sessions queryable by role |

---

## Cleanup

Archive the test task:

```bash
WRKQ_PROJECT_ROOT=$WRKQ_PROJECT_ROOT wrkq archive inbox/$TASK_SLUG --db "$WRKQ_DB"

# Archive work item
ARCHIVED_AT=$(date +%s)000
curl -s -X PATCH "$BASE/admin/work-items/$WORK_ITEM_ID" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"archivedAt\": $ARCHIVED_AT}" | jq '.archivedAt'
```

---

## Troubleshooting

### "Target not found: hannibal" (or other target)

ASP targets must be defined in the **project's root directory**, not in spaces-repo:

```bash
# Check targets exist
cat ~/praesidium/control-plane/asp-targets.toml

# Install/materialize targets
cd ~/praesidium/control-plane
bun run ~/praesidium/agent-spaces/packages/cli/bin/asp.js install
```

The target must include the persona's space:
```toml
[targets.hannibal]
compose = ["space:hannibal@dev", "space:defaults@stable"]
```

### "CHECK constraint failed: backend_kind"

Project has legacy `kind: "agent-sdk"` instead of `kind: "asp"`. Update the project:

```bash
curl -s -X PATCH "$BASE/admin/projects/$PROJECT" \
  -H "$TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sessionBackend":{"kind":"asp","harness":"agent-sdk","model":"opus-4-5"}}'
```

### "Work item or roster not found"
Ensure the work item was created and has a roster initialized via ensure-coordinator.

### "Roster member is not active"
Check member state - may be `paused` or `retired`. Only `active` members can execute turns.

### Session not resuming
Check `session.activeSessionId` on the roster member. If null, a new session will be created.

### ASP target skills not loading

1. Check session has correct target:
```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq '.backend.config.aspTargetName'
```

2. Verify target includes the skill space:
```bash
cat ~/praesidium/control-plane/asp-targets.toml | grep -A3 "targets.hannibal"
```

3. Ask the agent to list skills to confirm loading:
```bash
# Run a turn asking "List your available skills"
```

### Run stuck in "running"
- **Mock backend:** Expected - mock never emits completion
- **ASP backend:** Check CP logs: `tail -100 ~/.control-plane/logs/cp.log`

### Run fails with "start_failed"
Check CP logs for the specific error:
```bash
tail -50 ~/.control-plane/logs/cp.log | grep -i error
```

Common causes:
- ASP target not found (see above)
- Backend kind constraint violation (see above)
- Agent-spaces service not running (if using remote registry)

### Role-kind mismatch errors
Each role has specific `allowedRunKinds`:
- coordinator: `coord`
- triager: `triage`, `investigate`
- implementer: `implement`, `fix`, `refactor`
- reviewer: `review`
- tester: `test`

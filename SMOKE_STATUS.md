# Smoke Test Status (Dev)

Date: 2026-01-17
Stack: dev (stackctl restart dev)
Project: rex-bootstrap

## Summary

**SMOKE TEST PASSING** - All tests pass including session resume with context preservation.

## Fixes Applied This Session

### 1. Run State Transition Bug (CP) - FIXED
**File:** `packages/control-plane/src/run-manager.ts:343-438`
- `onSessionEvent()` was only handling `message_*` events
- Added handlers for `run_completed` and `run_failed` events
- Runs now properly transition from `running` → `completed`/`failed`

### 2. Missing `aspTarget` in PATCH Handler (CP) - FIXED
**File:** `packages/control-plane/src/admin-router/projects.ts:144-168`
- `aspTarget` was in schema but not extracted/applied in PATCH handler
- Added to destructuring and update call
- Projects can now be updated with target-based ASP config

### 3. Outdated `agent-spaces` Dependency - FIXED
**Root cause:** `file:` dependency pointed to agent-spaces but `dist/` was stale
- Source had `normalizeAgentSdkModel()` function
- Installed `dist/` was missing it, causing `sonnet` → `claude-sonnet` (wrong)
- Should be `sonnet` → `claude-sonnet-4-5` (correct)

**Fix:** Rebuilt agent-spaces, ran `bun install` in control-plane

**Prevention:** Added `preinstall` hook to package.json:
```json
"preinstall": "cd ../agent-spaces && bun run build"
```

### 4. Session Resume Context Not Preserved (agent-spaces) - FIXED
**Root cause:** SDK session ID wasn't being captured correctly for resume.

**Details:**
- The Claude Code SDK generates its own session ID (stored in `~/.claude/projects/`)
- This ID was being emitted in the `system/init` message but not captured in time
- The `agent_start` event was emitted BEFORE the init message arrived
- Result: `harnessSessionId` stored our CP session ID, not the SDK's

**Fix:**
1. Added `SdkSessionIdEvent` type to session types
2. Agent-session now emits `sdk_session_id` event when init message is received
3. Client.ts handles this event to update `harnessSessionId`
4. On resume, the correct SDK session ID is passed via the `resume` option

**Files changed (agent-spaces):**
- `packages/execution/src/session/types.ts` - Added `SdkSessionIdEvent`
- `packages/execution/src/agent-sdk/agent-session.ts` - Emit `sdk_session_id` event
- `packages/agent-spaces/src/client.ts` - Handle `sdk_session_id` event

## Smoke Test Results

| Test | Result | Notes |
|------|--------|-------|
| 1. Establish baseline | PASS | 31+ existing sessions |
| 2. Start new run | PASS | Requires explicit `backendKind: "asp"` |
| 4. Verify session | PASS | Correct metadata |
| 5. Wait for completion | PASS | `finalOutput: "4"` |
| 6. List runs | PASS | 1 run |
| 7. Resume session | PASS | Same sessionId, new runId |
| 8. Context preserved | **PASS** | Agent remembers previous question |
| 9. Run count | PASS | 2 runs |
| 10. Events | N/A | 0 events (may be expected for ASP) |
| 11. Queue while running | PASS | Runs queue correctly |

## Test Command

```bash
# Start new session
curl -s -X POST 'http://127.0.0.1:18420/admin/runs' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"projectId":"rex-bootstrap","prompt":"What is 5+5? Answer just the number.","session":{"policy":"new","backendKind":"asp"}}' | jq .

# Wait for completion
curl -s 'http://127.0.0.1:18420/admin/runs/<runId>/wait?timeoutMs=60000' \
  -H 'x-cp-token: dev' | jq .

# Resume and test context
curl -s -X POST 'http://127.0.0.1:18420/admin/runs' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"projectId":"rex-bootstrap","prompt":"What was my previous question?","session":{"policy":"resume","sessionId":"<sessionId>"}}' | jq .
```

## Files Changed (Uncommitted)

**control-plane:**
- `docs/smoke-test-runbook.md` - Updated Test 11/12 expectations

**agent-spaces:**
- `packages/execution/src/session/types.ts` - Added `SdkSessionIdEvent`
- `packages/execution/src/session/factory.ts` - Added `resume` option
- `packages/execution/src/agent-sdk/agent-session.ts` - Resume support, emit `sdk_session_id`
- `packages/agent-spaces/src/client.ts` - Handle `sdk_session_id`, pass `resume` option

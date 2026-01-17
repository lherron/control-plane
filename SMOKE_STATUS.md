# Smoke Test Status (Dev)

Date: 2026-01-17
Stack: dev (stackctl restart dev)
Project: rex-bootstrap

## Summary

**SMOKE TEST PASSING** - ASP runs complete successfully with correct model mapping.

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

## Current Project Config

```json
{
  "sessionBackend": {
    "kind": "asp",
    "harness": "agent-sdk",
    "model": "claude/sonnet"
  },
  "aspTarget": {
    "targetName": "default"
  },
  "rootDir": "/Users/lherron/praesidium/rex-home"
}
```

## Test Command

```bash
curl -s -X POST 'http://127.0.0.1:18420/admin/runs' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"projectId":"rex-bootstrap","prompt":"Say hello","session":{"policy":"new","backendKind":"asp"}}' | jq .

# Then wait:
curl -s 'http://127.0.0.1:18420/admin/runs/<runId>/wait?timeoutMs=60000' \
  -H 'x-cp-token: dev' | jq .
```

## Valid Model Options

For `agent-sdk` harness:
- `claude/sonnet`, `claude/opus`, `claude/haiku`
- `api/sonnet`, `api/opus`, `api/haiku` (if enabled)

Short forms like `sonnet` alone won't pass harness validation.

## Files Changed (Uncommitted)

- `packages/control-plane/src/run-manager.ts` - run_completed/run_failed handlers
- `packages/control-plane/src/admin-router/projects.ts` - aspTarget in PATCH
- `package.json` - preinstall hook
- `docs/smoke-test-runbook.md` - new test runbook

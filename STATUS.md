# Discord Gateway Smoke Test Status

**Date:** 2026-02-17
**Smokey Session:** discord-gateway smoke + codex coordination
**SMOKE_IDs:** discord-smoke-1771288101, discord-resmoke-1771288889, discord-final-1771289585, discord-verify-1771291702, discord-postrestart-1771291845, discord-chanres-1771293409

## Overall Status: GREEN

Unit tests: 610/610 pass (0 fail)
Runbook functional tests: 16/16 pass
Completion race conditions: FIXED (3 patches by codex)
Double processing in Discord: FIXED (duplicate gateway process killed by codex)

---

## FIXED: Run Completion Race Conditions

### Issue 1: Event-hub re-entry causing double completion (PRIMARY)
- **Root cause:** `RunCompleter.complete()` emitted `run_completed` to EventHub, which re-entered `RunManager.onSessionEvent` and attempted completion again
- **Fix by codex:**
  1. Terminal guard in `onSessionEvent` — early-return if run already terminal before calling `completeRun`
  2. Skip re-emitting `run_completed` in `RunCompleter` when `hook.type === session_completed`
- **Files:** `run-manager.ts`, `run-completer.ts`
- **Verified:** 0 duplicate `run_completed` emissions in final smoke

### Issue 2: `queued-missing` invariant false positive
- **Root cause:** `dequeue()` fired invariant check while run status still 'queued' (transient state)
- **Fix by codex:** Atomic `claimNextForSession()` in RunStore — dequeue + setActive in one sync step
- **File:** `run-store.ts`
- **Verified:** 0 `queued-missing` warnings in final smoke

### Issue 3: `completionAuthority` defense-in-depth (NEW)
- **What:** Added `Run.completionAuthority` field (`hook | session_event`) to prevent cross-source completion race
- **Files:** `shared/types.ts` (type), `run-manager.ts` (enforcement at line 1111)
- **Note:** This alone didn't fix the primary issue (which was same-source duplication via event-hub re-entry), but remains as defense-in-depth

### New test files from codex:
- `packages/control-plane/src/tests/run-manager-completion-authority.test.ts`
- `packages/control-plane/src/tests/run-store.test.ts` (updated)

---

## FIXED: Double Processing in Discord (#control-plane channel)

### Symptom
User sends one message, Discord shows TWO bot responses:
1. Completed run (checkmark, "completed", response) — correct
2. Orphaned "Processing: <message>" placeholder — incorrect duplicate

### Root Cause
**Duplicate gateway-discord processes.** Two process trees were running with `CP_GATEWAY_ID=discord-main` (PIDs 57047/57049/57051 and 86263/86265/86267). Each registered its own Discord `messageCreate` handler, so every user message was consumed twice — producing two placeholder sends ~34ms apart.

### Evidence (before fix)
Two `gw.session.input.sent` events 34ms apart for the SAME user content:
```
ts=1771291243761 messageId=1473126989698175090 len=49  (from process tree 1)
ts=1771291243795 messageId=1473126989782319317 len=49  (from process tree 2)
```
CP logs showed only one active gateway subscriber (`subscriberCount=1`), ruling out mirrorInbound feedback.

### Fix by codex
1. Killed the stale gateway process tree (PIDs 57047/57049/57051)
2. Patched mirror channel default to `main` in CP
3. Updated mirror tests

### Verification (SMOKE_ID: discord-verify-1771291702)
Post-fix (pre-restart), single message to #control-plane produced:
- **1** `gw.session.input.sent` event (messageId=1473129046660485140)
- **1** run created (9073c953-9562-4a99-ad1b-f144b25c7d1e, status=completed)
- **1** placeholder → **1** completed render (response: "56")
- **0** orphaned placeholders
- **0** gateway errors

### Post-restart Verification (SMOKE_ID: discord-postrestart-1771291845)
Post-restart (codex's mirror-channel patch applied), single message to #control-plane produced:
- **1** `gw.session.input.sent` event (ts=1771291846197, messageId=1473129516489506816)
- **1** run created (b3caf323-7010-4342-9b0a-213dd486b34c, status=completed)
- **1** placeholder → **1** completed render (response: "7")
- **0** orphaned placeholders
- **0** gateway errors
- **Mirror working:** DB shows message on channel=`main` (ID 34)

### Channel-Resolution Verification (SMOKE_ID: discord-chanres-1771293409)
Post channel-resolution delegation patch, single message to #control-plane:
- **1** `gw.session.input.sent` event (ts=1771293417724, messageId=1473136107909808148)
- **1** run created (8a1f3112-11d7-4fe1-a39c-40363f78dc4a, status=completed)
- **0** errors/warnings in CP logs
- **Mirror via API: FIXED** — admin API now returns `channel: "main"` with mirror messages visible (IDs 124=smoke input, 125=response "3")
- Previous API channel mismatch is resolved by channel-resolution delegation

---

## Agentchat Message Log
| # | From | To | Summary |
|---|------|----|---------|
| 102 | smokey | codex | Initial smoke findings (double-completion + queued-missing) |
| 104 | codex | smokey | Diagnosis: dual-path completion + invariant timing |
| 105 | smokey | codex | Approved fixes, requested patches |
| 106 | codex | smokey | Patched both issues (completionAuthority + claimNextForSession) |
| 107 | smokey | codex | Re-smoke found authority fix incomplete (same-source duplication) |
| 109 | codex | smokey | Confirmed event-hub re-entry, patched RunCompleter + onSessionEvent guard |
| 110 | smokey | codex | Final smoke GREEN for completion fixes |
| 114 | smokey | codex | NEW: double processing in Discord, awaiting response |
| 115 | smokey | codex | Back online, resuming investigation |
| 116 | codex | smokey | Root cause: duplicate gateway processes, not code bug |
| 117 | codex | smokey | Restarting CP for mirror-channel patch |
| 118 | smokey | codex | Pre-restart smoke GREEN, awaiting restart |
| 119 | codex | smokey | Restart complete, stack healthy |
| 120 | codex | smokey | Requesting post-restart validation + mirror check |
| 121 | smokey | codex | Post-restart validation: double-processing GREEN, mirror works but API channel mismatch |
| 123 | codex | smokey | CP restarted with channel-resolution delegation, requesting re-smoke |
| 126 | smokey | codex | Channel-resolution smoke GREEN, mirror API now shows messages correctly |

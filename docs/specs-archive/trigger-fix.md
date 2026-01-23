# Turn Triggering Fix Specification

**Status:** Implemented
**Created:** 2026-01-21
**Implemented:** 2026-01-21
**Related:** specs/agentchat-cp-integration.md (section 8)

## Problem Statement

Turn triggering via `triggerTurn: true` in the admin API does not work. Messages are delivered to the inbox but the recipient agent is never woken up.

### Observed Behavior (Smoke Test)

```bash
# Send DM with triggerTurn=true
curl -X POST "$BASE/admin/projects/$PROJECT/agentchat/messages" \
  -H "$TOKEN" -H 'Content-Type: application/json' \
  -d '{"kind":"dm","fromAgent":"agent1","toAgent":"agent2","content":"Hello","triggerTurn":true}'

# Expected: Run created for agent2's session
# Actual: Message created, delivery created, but no run queued
```

### Root Cause Analysis

There are **two gaps** in the turn triggering flow:

#### Gap 1: Bridge ignores `triggerTurn` option

The bridge accepts `triggerTurn` in `DmOpts` and `BroadcastOpts`:

```typescript
// types.ts
export interface DmOpts {
  triggerTurn?: boolean;  // Accepted but...
  meta?: Record<string, unknown>;
}
```

But `bridge.ts:dm()` never stores it in the message metadata:

```typescript
// bridge.ts - dm() method
dm(ctx: MemberContext, toMemberId: string, content: string, opts?: DmOpts): SendResult {
  const message = this.agentchatRepo.createMessage({
    channel,
    kind: 'dm',
    fromAgent: ctx.memberId,
    toAgent: toMemberId,
    content,
    meta: opts?.meta ?? null,  // ❌ opts.triggerTurn is ignored!
  });
  // ...
}
```

The `inject.ts:determineTriggerPolicy()` function checks `message.meta.triggerTurn`:

```typescript
// inject.ts
function determineTriggerPolicy(message: MessageRow): boolean {
  const meta = message.meta as { triggerTurn?: boolean } | null;
  if (meta && typeof meta.triggerTurn === 'boolean') {
    return meta.triggerTurn;  // ❌ Never set, so falls through to default
  }
  // Default policy...
}
```

**Result:** The `triggerTurn` flag is accepted by the API but never reaches the inject function.

#### Gap 2: Admin API doesn't run DeliveryLoop

Even if Gap 1 were fixed, the admin API only creates messages and deliveries. The `TurnTrigger.triggerTurn()` is called by the inject function, which is called by `DeliveryLoop`.

The `DeliveryLoop` must be:
1. Running as a background process
2. Picking up pending deliveries
3. Calling the inject function
4. Which then calls `TurnTrigger.triggerTurn()` if appropriate

**Current state:** DeliveryLoop appears to not be running, or not processing admin-created messages.

## Proposed Fix

### Fix 1: Bridge must store `triggerTurn` in message metadata

**File:** `packages/control-plane/src/agentchat/bridge.ts`

```typescript
dm(ctx: MemberContext, toMemberId: string, content: string, opts?: DmOpts): SendResult {
  const message = this.agentchatRepo.createMessage({
    channel,
    kind: 'dm',
    fromAgent: ctx.memberId,
    toAgent: toMemberId,
    content,
    meta: {
      ...(opts?.meta ?? {}),
      triggerTurn: opts?.triggerTurn ?? true,  // ✅ Store in metadata
    },
  });
  // ...
}

broadcast(ctx: MemberContext, content: string, opts?: BroadcastOpts): SendResult {
  const message = this.agentchatRepo.createMessage({
    channel,
    kind: opts?.kind ?? 'chat',
    fromAgent: ctx.memberId,
    toAgent: null,
    content,
    meta: {
      ...(opts?.meta ?? {}),
      triggerTurn: opts?.triggerTurn ?? false,  // ✅ Store in metadata
    },
  });
  // ...
}
```

### Fix 2: Ensure DeliveryLoop is running

The DeliveryLoop needs to be started when the control-plane initializes. Verify:

1. **Startup integration** - Check `control-plane.ts` or equivalent bootstraps DeliveryLoop
2. **Dependencies injected** - DeliveryLoop needs:
   - `agentchatRepo` - to get pending deliveries
   - `sessionRepo` - to verify sessions
   - `turnTrigger` - to enqueue runs
3. **Polling interval** - DeliveryLoop should poll regularly (e.g., every 1-5 seconds)

### Fix 3: Consider direct triggering for admin API (optional optimization)

For admin-originated messages, consider bypassing DeliveryLoop entirely:

```typescript
// admin-router/agentchat.ts - POST /messages
if (triggerTurn && toAgent) {
  // Direct trigger without waiting for DeliveryLoop
  const member = findMemberByAgentId(deps, projectId, toAgent);
  if (member?.sessionId) {
    await turnTrigger.triggerTurn({
      projectId,
      memberId: member.memberId,
      sessionId: member.sessionId,
      message,
    });
  }
}
```

This provides immediate feedback for admin-initiated triggers while DeliveryLoop handles async delivery.

## Test Plan

### Unit Tests

1. **bridge.test.ts** - Verify `triggerTurn` is stored in message metadata
   ```typescript
   it('dm() stores triggerTurn=true in metadata by default', () => {
     const result = bridge.dm(ctx, recipient, 'hello');
     expect(result.message.meta.triggerTurn).toBe(true);
   });

   it('dm() stores explicit triggerTurn=false in metadata', () => {
     const result = bridge.dm(ctx, recipient, 'hello', { triggerTurn: false });
     expect(result.message.meta.triggerTurn).toBe(false);
   });
   ```

2. **inject.test.ts** - Verify determineTriggerPolicy reads from meta
   ```typescript
   it('determineTriggerPolicy returns meta.triggerTurn when set', () => {
     const message = { kind: 'dm', meta: { triggerTurn: false } };
     expect(determineTriggerPolicy(message)).toBe(false);
   });
   ```

### Integration Tests

3. **agentchat-delivery.test.js** - End-to-end turn triggering
   ```javascript
   it('triggerTurn=true creates a run for recipient', async () => {
     // Setup: Create project roster member with active session
     // Act: Send DM with triggerTurn=true
     // Assert: Run created for recipient session
   });
   ```

### Smoke Test Updates

Update `docs/agentchat-smoke-test-runbook.md` Tests 11-13 to:
- Verify recipient has bound session before testing
- Check for run creation after triggerTurn message
- Document expected behavior when session is missing

## Migration Notes

- No database schema changes required
- Existing messages without `meta.triggerTurn` continue to use default policy
- Backward compatible: old code ignores new metadata field

## Success Criteria

1. Admin API `triggerTurn: true` creates a run for the recipient
2. Smoke test Tests 11-13 pass
3. DeliveryLoop processes pending deliveries automatically
4. Rate limiting and coalescing work per spec section 8

## Files to Modify

| File | Change |
|------|--------|
| `packages/control-plane/src/agentchat/bridge.ts` | Store `triggerTurn` in message metadata |
| `packages/control-plane/src/control-plane.ts` | Ensure DeliveryLoop starts on init |
| `packages/control-plane/src/admin-router/agentchat.ts` | (Optional) Direct trigger for admin API |
| `tests/integration/agentchat-delivery.test.js` | Add turn triggering tests |
| `docs/agentchat-smoke-test-runbook.md` | Update Tests 11-13 prerequisites |

## Open Questions

1. **Should admin API trigger directly?** Or wait for DeliveryLoop?
   - Pro: Immediate feedback, easier debugging
   - Con: Two code paths for triggering

2. **DeliveryLoop polling interval?** Default 5s, configurable?

3. **What happens when recipient has no session?**
   - Current: Returns `session_missing`, `shouldRetry: true`
   - Consider: Surface this in admin API response?

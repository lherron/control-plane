# Sidecar Rework Implementation Plan

## Overview

Transform the sidecar from an out-of-band processor into a **preprocessing router** that triages incoming messages. Simple queries are handled directly by "Master" (fast, cheap); complex tasks go to "Blaster" (full agent).

```
        ┌─────────────┐
        │   MASTER    │  ← Fast triage + simple responses
        │  (Sidecar)  │
        └──────┬──────┘
               │ routes complex work to
        ┌──────▼──────┐
        │   BLASTER   │  ← Full pi-session agent
        │   (Agent)   │
        └─────────────┘
```

**Key insight:** Don't send Blaster to answer "what time is it?"

See `SIDECAR_REWORK.md` for full architectural details.

---

## Implementation Phases

### Phase 1: Shared Types & Protocol

**Goal:** Define the data structures needed for triage and dual-persona responses.

**Files to modify:**
- `packages/shared/src/types.ts` (or new file)
- `packages/protocol/src/schemas.ts`

**Tasks:**

1. Add `Persona` type:
   ```typescript
   interface Persona {
     id: string;              // 'master' | 'blaster'
     displayName: string;
     avatarUrl?: string;
   }
   ```

2. Add `TriageResult` type:
   ```typescript
   interface TriageResult {
     handler: 'sidecar' | 'agent';
     reason?: string;
     confidence?: number;
   }
   ```

3. Add `SidecarResponse` type:
   ```typescript
   interface SidecarResponse {
     projectId: ProjectId;
     conversationId: string;
     ui: UiHandle;
     content: string;
     persona: Persona;
     actions?: Action[];  // buttons if needed
   }
   ```

4. Extend `RenderFrame` with optional `persona` field

5. Add protocol schema `CpSidecarResponseSchema` for envelope type `cp.sidecar.response`

**Tests:** Unit tests for schema validation

---

### Phase 2: Sidecar Triage Service

**Goal:** Implement the routing logic that decides Master vs Blaster.

**Files to modify:**
- `packages/sidecar/src/triage.ts` (new)
- `packages/sidecar/src/responder.ts` (new)
- `packages/sidecar/src/index.ts`

**Tasks:**

1. Create `SidecarTriageService` interface:
   ```typescript
   interface SidecarTriageService {
     triage(input: NormalizedInput, context: TriageContext): Promise<TriageResult>;
   }
   ```

2. Implement `HybridTriageService`:
   - Rule-based fast path (pattern matching for `/status`, `/help`, etc.)
   - Simple query detection (greetings, time queries, meta questions)
   - Optional LLM classifier for ambiguous cases (haiku)
   - Default to agent for anything with code/tool keywords

3. Create `SidecarResponder` interface:
   ```typescript
   interface SidecarResponder {
     respond(input: NormalizedInput, triage: TriageResult, ctx: TriageContext): Promise<SidecarResponse>;
   }
   ```

4. Implement basic responder:
   - Template responses for commands (`/status`, `/help`)
   - LLM responses for simple queries (haiku with transcript context)

**Tests:**
- Unit tests for pattern matching
- Integration tests for triage decisions

---

### Phase 3: Control Plane Integration

**Goal:** Insert triage step before run queue; emit sidecar responses.

**Files to modify:**
- `packages/control-plane/src/input-router.ts` (new)
- `packages/control-plane/src/index.ts`
- `packages/control-plane/src/gateway-server.ts`

**Tasks:**

1. Create `InputRouter` class:
   ```typescript
   class InputRouter {
     constructor(
       private triage: SidecarTriageService,
       private responder: SidecarResponder,
       private runs: RunManager,
       private sendToGateway: SendToGatewayFn,
     ) {}

     async routeInput(gatewayId: string, input: NormalizedInput): Promise<void>;
   }
   ```

2. Wire `InputRouter` into `onSessionInput` handler:
   - Before: `onSessionInput` → `runs.enqueue()`
   - After: `onSessionInput` → `inputRouter.routeInput()` → either sidecar response OR `runs.enqueue()`

3. Implement sidecar response emission:
   - Build `cp.sidecar.response` envelope
   - Send to gateway via `sendToGateway()`
   - Optionally log interaction to transcript

4. Add configuration for sidecar enable/disable per space

**Tests:**
- Integration test: message triaged to sidecar → response emitted
- Integration test: message triaged to agent → normal run flow

---

### Phase 4: Discord Gateway - Dual Bot

**Goal:** Two Discord bot clients; Master receives messages, both render responses.

**Files to modify:**
- `packages/gateway-discord/src/dual-bot.ts` (new)
- `packages/gateway-discord/src/index.ts`

**Tasks:**

1. Create `DualBotGateway` class:
   ```typescript
   class DualBotGateway {
     private master: Client;   // receives messages, renders sidecar
     private blaster: Client;  // renders agent responses

     async start(): Promise<void>;
     async render(event: CpEvent): Promise<void>;
   }
   ```

2. Update environment variable handling:
   ```
   DISCORD_MASTER_TOKEN  - Sidecar bot
   DISCORD_BLASTER_TOKEN - Agent bot (existing DISCORD_TOKEN)
   ```

3. Message receiving:
   - Only Master listens for `MessageCreate`
   - Existing message handling logic moves to Master

4. Response rendering:
   - `cp.sidecar.response` → Master client sends/edits
   - `cp.session.event` → Blaster client sends/edits (existing logic)

5. Button interaction handling:
   - Master buttons: `master:${projectId}:${actionId}`
   - Blaster buttons: `blaster:${projectId}:${runId}:${actionId}`
   - Each client handles its own interactions

6. Graceful fallback:
   - If `DISCORD_MASTER_TOKEN` not set, fall back to single-bot mode
   - Log warning about reduced functionality

**Tests:**
- Manual testing with two bot accounts
- Unit tests for button customId parsing

---

### Phase 5: Configuration & CLI

**Goal:** Allow enabling/configuring sidecar per space.

**Files to modify:**
- `packages/shared/src/space.ts` (or types file)
- `packages/cli/src/commands/space.ts`
- `packages/control-plane/src/space-repo.ts`

**Tasks:**

1. Extend `SpaceConfig`:
   ```typescript
   interface SpaceConfig {
     // existing...
     personas?: {
       master?: Persona;
       blaster?: Persona;
     };
     sidecar?: {
       enabled: boolean;
       mode: 'rules' | 'llm' | 'hybrid';
       triageModel?: string;
       alwaysHandlePatterns?: string[];
       neverHandlePatterns?: string[];
     };
   }
   ```

2. Add CLI commands:
   - `rex space sidecar enable <spaceId>`
   - `rex space sidecar disable <spaceId>`
   - `rex space sidecar config <spaceId> --mode hybrid`

3. Add persona configuration:
   - `rex space persona master <spaceId> --name "Master" --avatar <url>`
   - `rex space persona blaster <spaceId> --name "Blaster" --avatar <url>`

---

## Dependencies

```
Phase 1 (Types) ──┬──► Phase 2 (Triage) ──► Phase 3 (CP Integration)
                  │                                    │
                  │                                    ▼
                  └──────────────────────────► Phase 4 (Discord Dual Bot)
                                                       │
                                                       ▼
                                               Phase 5 (Config/CLI)
```

- Phase 1 must complete first (types needed everywhere)
- Phases 2 and 4 can partially parallelize
- Phase 3 depends on Phase 2
- Phase 4 can start after Phase 1, integrate with Phase 3
- Phase 5 can start after Phase 3

---

## Environment Setup

Before starting, ensure:

1. **Discord Developer Portal:**
   - Create second application for Master bot
   - Create bot, copy token
   - Generate invite URL with permissions:
     - Send Messages, Embed Links, Attach Files
     - Read Message History, Add Reactions
     - Read Messages/View Channels (Master only)
   - Invite both bots to test server

2. **Environment variables:**
   ```bash
   DISCORD_MASTER_TOKEN=<master-bot-token>
   DISCORD_BLASTER_TOKEN=<existing-bot-token>
   ```

3. **Anthropic API key** (for haiku triage classifier):
   ```bash
   ANTHROPIC_API_KEY=<key>
   ```

---

## Testing Strategy

### Unit Tests
- Triage pattern matching
- TriageResult schema validation
- Button customId parsing

### Integration Tests
- Message → triage → sidecar response flow
- Message → triage → agent run flow
- Sidecar response renders in Discord (mock)

### E2E Tests
- Send message to Discord channel
- Verify correct bot responds (Master vs Blaster)
- Verify button interactions work on both

### Manual Testing Checklist
- [ ] Simple greeting → Master responds
- [ ] `/status` command → Master responds
- [ ] "Fix the bug in X" → Blaster responds
- [ ] Master response with buttons → clicks work
- [ ] Blaster response with buttons → clicks work
- [ ] Sidecar disabled → all messages go to Blaster

---

## Rollout Plan

1. **Dev/staging first:**
   - Deploy with sidecar disabled by default
   - Enable for test spaces only

2. **Gradual enablement:**
   - Start with `mode: 'rules'` (no LLM, pattern matching only)
   - Monitor triage accuracy
   - Upgrade to `mode: 'hybrid'` once confident

3. **Fallback:**
   - If sidecar causes issues, disable via space config
   - No code deployment needed to disable

---

## Open Questions

1. **Transcript logging:** Should sidecar interactions be logged to the main transcript?
   - Pro: Full history visible to agent
   - Con: Pollutes transcript with trivial exchanges

2. **Sidecar context window:** How much transcript history does Master need for responses?
   - Proposal: Last 10 messages, summarized if long

3. **Rate limiting:** Should Master have separate rate limits from Blaster?
   - Proposal: Yes, Master can be more permissive (cheaper)

4. **Error handling:** If triage fails, default to agent or error?
   - Proposal: Default to agent (fail-safe)

---

## Quick Start

To begin implementation in a new session:

```bash
# Read the design doc first
cat SIDECAR_REWORK.md

# Start with Phase 1 - add types to shared package
cd packages/shared/src

# Then protocol schemas
cd packages/protocol/src
```

Key files to understand first:
- `packages/shared/src/types.ts` - existing type definitions
- `packages/protocol/src/schemas.ts` - existing Zod schemas
- `packages/control-plane/src/index.ts` - where `onSessionInput` is wired
- `packages/gateway-discord/src/index.ts` - current single-bot implementation
- `packages/sidecar/src/` - current (minimal) sidecar implementation

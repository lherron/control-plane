# Implementation Plan: Agentchat-CP Integration

**Spec Version:** 1.1.0
**Plan Version:** 1.2.0
**Date:** 2026-01-21
**Branch:** `agentchat-cp-integration`

---

## Current Status

| Metric | Value |
|--------|-------|
| **Overall Progress** | 100% (31/31 tasks complete) |
| **Current Phase** | Phase 8 COMPLETE |
| **Next Action** | Integration ready |
| **Blockers** | None |

### Phase Progress Summary

| Phase | Priority | Status | Tasks |
|-------|----------|--------|-------|
| 1. Foundation | P0 | COMPLETE | 6/6 |
| 2. Core Bridge | P0 | COMPLETE | 4/4 |
| 3. Message Operations | P1 | COMPLETE | 4/4 |
| 4. Claims System | P1 | COMPLETE | 1/1 |
| 5. Admin API | P1 | COMPLETE | 5/5 |
| 6. Lifecycle Hooks | P1 | COMPLETE | 2/2 |
| 7. Testing | P0/P1 | COMPLETE | 12/12 |
| 8. Documentation | P2 | COMPLETE | 3/3 |

### Implementation Artifacts Status

| Artifact | Status | Notes |
|----------|--------|-------|
| Migration 026-agentchat.ts | CREATED | agentchat_agents, agentchat_messages, agentchat_deliveries, agentchat_claims, agentchat_session_inbox tables |
| src/agentchat/ directory | CREATED | types.ts, channel.ts, channel.test.ts, index.ts, bridge.ts, delivery-loop.ts, inject.ts, trigger.ts, inbox-context.ts, tools.ts, validation.ts |
| AgentchatRepository | CREATED | Full CRUD for agents, messages, deliveries, claims, inbox |
| AgentchatBridge | CREATED | Core class with sync, broadcast, DM, claim, release methods |
| DeliveryLoop | CREATED | Polling loop with retry, backoff, max attempts |
| Session Injection API | CREATED | createInjectFunction with session lookup, deduplication, turn triggering |
| TurnTrigger | CREATED | Coalescing and rate limiting for agentchat.inbox runs |
| InboxContextBuilder | CREATED | Formats and drains inbox messages for runs |
| tools.ts | CREATED | Tool schemas, handlers, dispatcher for broadcast/dm/claim/release |
| validation.ts | CREATED | Content validation (50KB max), path validation, TTL validation |
| agentchat-bridge.test.ts | CREATED | 30 passing tests |
| delivery-loop.test.ts | CREATED | 17 passing tests |
| inject.test.ts | CREATED | 11 passing tests |
| trigger.test.ts | CREATED | 10 passing tests |
| tools.test.ts | CREATED | 40+ passing tests |
| validation.test.ts | CREATED | 25+ passing tests |
| agentchat-delivery.test.js | CREATED | 12 integration tests for DM delivery, broadcast, claims, tool execution |
| Admin API routes | CREATED | admin-router/agentchat.ts with all endpoints |
| Tool execution endpoint | CREATED | POST /projects/:projectId/agentchat/tools/execute with session-based auth |
| Tool definitions endpoint | CREATED | GET /projects/:projectId/agentchat/tools for listing available tools |
| ProjectRosterCallbacks | CREATED | Interface in repository-interfaces.ts with onRosterChanged callback |
| Roster callback wiring | CREATED | setCallbacks() in ProjectRosterRepositoryDb, invoked after COMMIT |
| Bridge initialization | CREATED | AgentchatBridge created in index.ts with roster callback integration |
| resetFailedDeliveries | CREATED | Repository method to retry failed deliveries for a channel |
| retryFailedDeliveries | CREATED | Bridge wrapper method exposed via admin sync endpoint |

---

## Overview

This plan implements the agentchat-control-plane integration as specified in `specs/agentchat-cp-integration.md`. The goal is to enable roster members to communicate via broadcast/DM messages, with optional human participation through the agentchat CLI.

## Existing Infrastructure to Leverage

| Component | Location | Use For |
|-----------|----------|---------|
| Project Roster System | `src/project-roster.ts`, `src/admin-router/project-rosters.ts` | Member identity, state management, session association |
| Session Management | `src/db/repositories/`, `ISessionRepository` | Session creation, status tracking |
| Run Manager | `src/run-manager.ts` | Enqueueing runs, run lifecycle |
| SQLite Infrastructure | `src/db/sqlite-state.ts` | WAL mode, transactions, migrations pattern |
| Migration System | `src/db/migrations/` | Schema versioning pattern (currently at 025) |
| Event Hub | EventHub pattern in admin-router | Real-time event distribution |
| Admin Router | `src/admin-router/` | HTTP endpoint patterns |
| Shared Types | `@lherron/shared` types.ts | WorkItemRosterMember, SessionRecord, etc. |

---

## Phase 1: Foundation (P0)

**Status:** COMPLETE
**Blocking:** All other phases depend on this

These items are required for any agentchat functionality to work.

### 1.1 Agentchat Database Schema and Migrations

**Priority:** P0
**Dependencies:** None
**Effort:** Small
**Status:** COMPLETE

Create the agentchat SQLite database with core tables.

- [x] Create migration `026-agentchat.ts` with schema:
  ```sql
  -- agents table: roster member -> agent row mapping
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,           -- memberId
    channel TEXT NOT NULL,         -- canonicalProjectChannel(projectId)
    transport TEXT NOT NULL,       -- "control-plane-session"
    target TEXT NOT NULL,          -- "{projectId}/{memberId}"
    active INTEGER NOT NULL DEFAULT 1,
    guard_prefix TEXT DEFAULT '# [agentchat] ',
    enter_policy TEXT DEFAULT 'never',
    metadata TEXT,                 -- JSON: projectId, roleName, persona, sessionId
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX agents_channel ON agents(channel);
  CREATE INDEX agents_active ON agents(channel, active);

  -- messages table: all message types (chat, dm, status, claim, release, system)
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    kind TEXT NOT NULL,            -- chat, dm, status, claim, release, system
    from_agent TEXT NOT NULL,
    to_agent TEXT,                 -- null for broadcast
    content TEXT NOT NULL,
    meta TEXT,                     -- JSON
    created_at INTEGER NOT NULL,
    FOREIGN KEY (from_agent) REFERENCES agents(id)
  );
  CREATE INDEX messages_channel ON messages(channel, created_at);
  CREATE INDEX messages_to_agent ON messages(to_agent, created_at);

  -- deliveries table: per-recipient delivery tracking
  CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    to_agent TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending, delivered, failed
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    delivered_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (message_id) REFERENCES messages(id),
    FOREIGN KEY (to_agent) REFERENCES agents(id)
  );
  CREATE INDEX deliveries_pending ON deliveries(status, to_agent);
  CREATE INDEX deliveries_message ON deliveries(message_id);

  -- claims table: advisory file/directory claims
  CREATE TABLE claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    path TEXT NOT NULL,
    scope TEXT NOT NULL,           -- file, directory
    note TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(channel, path),
    FOREIGN KEY (agent_id) REFERENCES agents(id)
  );
  CREATE INDEX claims_channel ON claims(channel);
  CREATE INDEX claims_agent ON claims(agent_id);

  -- session_inbox table: injected messages pending processing
  CREATE TABLE session_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,   -- agentchat message.id
    dedupe_key TEXT NOT NULL UNIQUE,
    consumed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (message_id) REFERENCES messages(id)
  );
  CREATE INDEX session_inbox_pending ON session_inbox(session_id, consumed, created_at);
  ```

- [x] Update `src/db/migrations/index.ts` to include migration 026
- [x] Ensure WAL mode and busy_timeout >= 3000ms (matches spec section 4.1)

**Files to create/modify:**
- `packages/control-plane/src/db/migrations/026-agentchat.ts` (new)
- `packages/control-plane/src/db/migrations/index.ts` (modify)

---

### 1.2 Agentchat Repository Layer

**Priority:** P0
**Dependencies:** 1.1
**Effort:** Medium
**Status:** COMPLETE

Create repository interfaces and implementations for agentchat data access.

- [x] Create `IAgentchatRepository` interface:
  ```typescript
  interface IAgentchatRepository {
    // Agents
    upsertAgent(agent: AgentRow): void;
    getAgent(agentId: string): AgentRow | undefined;
    getAgentsByChannel(channel: string): AgentRow[];
    setAgentActive(agentId: string, active: boolean): void;

    // Messages
    createMessage(msg: CreateMessageParams): MessageRow;
    getMessage(messageId: number): MessageRow | undefined;
    getMessages(channel: string, opts?: { limit?: number; after?: number }): MessageRow[];
    getDirectMessages(agentId: string, opts?: { limit?: number }): MessageRow[];

    // Deliveries
    createDelivery(delivery: CreateDeliveryParams): void;
    getPendingDeliveries(toAgent?: string): DeliveryRow[];
    updateDeliveryStatus(deliveryId: number, status: string, error?: string): void;
    markDelivered(deliveryId: number): void;

    // Claims
    createClaim(claim: CreateClaimParams): ClaimRow;
    getClaim(channel: string, path: string): ClaimRow | undefined;
    getClaims(channel: string): ClaimRow[];
    deleteClaim(channel: string, path: string): boolean;

    // Session Inbox
    injectToInbox(params: InjectParams): { created: boolean };
    getUnconsumedInbox(sessionId: string): InboxEntry[];
    markInboxConsumed(inboxIds: number[]): void;
  }
  ```

- [x] Implement `AgentchatRepository` class with SQLite statements
- [x] Add transaction support for multi-table operations

**Files to create:**
- `packages/control-plane/src/db/repositories/agentchat-repository.ts` (new)
- `packages/control-plane/src/repository-interfaces.ts` (modify - add interface)

---

### 1.3 Channel Canonicalization Utility

**Priority:** P0
**Dependencies:** None
**Effort:** Small
**Status:** COMPLETE

Implement channel name canonicalization per spec section 4.2.

- [x] Create utility function:
  ```typescript
  function canonicalProjectChannel(projectId: string): string {
    // Replace invalid chars with underscore
    // Allowed: [a-zA-Z0-9._-]
    return projectId.replace(/[^a-zA-Z0-9._-]/g, '_');
  }
  ```
- [x] Add unit tests for edge cases

**Files to create:**
- `packages/control-plane/src/agentchat/channel.ts` (new)
- `packages/control-plane/src/agentchat/channel.test.ts` (new)

---

## Phase 2: Core Bridge (P0)

**Status:** IN PROGRESS
**Dependencies:** Phase 1 must be complete

The AgentchatBridge is the central integration component.

### 2.1 AgentchatBridge Core Class

**Priority:** P0
**Dependencies:** 1.1, 1.2, 1.3
**Effort:** Large
**Status:** COMPLETE

Create the bridge that connects roster members to agentchat.

- [x] Create `AgentchatBridge` class:
  ```typescript
  class AgentchatBridge {
    constructor(deps: {
      agentchatRepo: IAgentchatRepository;
      projectRosters: IProjectRosterRepository;
      sessionRepo: ISessionRepository;
      runManager: RunManager;
      stateDir: string;
    });

    // Lifecycle
    start(): void;
    stop(): void;

    // Sync (called on roster changes)
    syncRosterToAgents(projectId: string): void;

    // Internal tool surface (called by roster members)
    broadcast(ctx: MemberContext, content: string, opts?: BroadcastOpts): MessageRow;
    dm(ctx: MemberContext, toMemberId: string, content: string, opts?: DmOpts): MessageRow;
    claim(ctx: MemberContext, path: string, scope: string, opts?: ClaimOpts): ClaimRow;
    release(ctx: MemberContext, path: string, opts?: ReleaseOpts): boolean;
  }
  ```

- [x] Implement roster-to-agent sync logic (spec section 5.1):
  - `AgentRow.id = memberId`
  - `AgentRow.channel = canonicalProjectChannel(projectId)`
  - `AgentRow.transport = "control-plane-session"`
  - `AgentRow.target = "{projectId}/{memberId}"`
  - `AgentRow.active = 1` iff `member.state === 'active'`
  - Metadata: `{ projectId, roleName, persona, sessionId }`

- [x] Implement sender identity derivation (spec section 5.2):
  - `fromMemberId` MUST be derived from `MemberContext`, never from request body
  - MemberContext carries authenticated member identity

**Files to create:**
- `packages/control-plane/src/agentchat/bridge.ts` (new)
- `packages/control-plane/src/agentchat/types.ts` (new)
- `packages/control-plane/src/agentchat/index.ts` (new)

---

### 2.2 Delivery Loop

**Priority:** P0
**Dependencies:** 2.1
**Effort:** Medium
**Status:** COMPLETE

Implement the delivery loop per spec section 7.1.

- [x] Create `DeliveryLoop` class:
  ```typescript
  class DeliveryLoop {
    constructor(deps: {
      agentchatRepo: IAgentchatRepository;
      inject: (params: InjectParams) => Promise<InjectResult>;
      pollIntervalMs?: number;  // default 500ms
    });

    start(): void;
    stop(): void;
  }
  ```

- [x] Implement polling logic:
  - Poll `deliveries` for `pending` or `failed` where `to_agent` is active roster member
  - Attempt delivery via injection API
  - Update status and retry metadata
  - Backoff on repeated DB busy errors

- [x] Implement retry policy:
  - Exponential backoff up to max attempts
  - Classify errors: recipient inactive, session missing, transport error

**Files created:**
- `packages/control-plane/src/agentchat/delivery-loop.ts`
- `packages/control-plane/src/tests/delivery-loop.test.ts` (17 tests)

---

### 2.3 Session Injection API

**Priority:** P0
**Dependencies:** 2.1
**Effort:** Medium
**Status:** COMPLETE

Implement the internal injection API per spec section 7.2.

- [x] Create injection function:
  - `createInjectFunction()` factory returns inject function for DeliveryLoop
  - Accepts `InjectParams`: projectId, memberId, message, agent, delivery
  - Returns `InjectAttemptResult` with success, error, errorCode, shouldRetry

- [x] Implement idempotent injection:
  - Builds `dedupeKey` as `${channel}:${messageId}:${memberId}`
  - Uses `agentchatRepo.injectToInbox()` which handles deduplication
  - Returns success=true even on dedupe (idempotent)

- [x] Implement session lookup:
  - Gets sessionId from `agent.metadata.sessionId`
  - Verifies session exists and is active via `sessionRepo.getSession()`
  - Returns `session_missing` error with `shouldRetry=true` if not found/inactive

- [x] Implement turn triggering (if `triggerTurn=true`):
  - Determines trigger policy based on message kind (DM=true, others=false)
  - Respects explicit `triggerTurn` in message meta
  - Calls `TurnTrigger.triggerTurn()` for coalescing and rate limiting

**Files created:**
- `packages/control-plane/src/agentchat/inject.ts`
- `packages/control-plane/src/tests/inject.test.ts` (11 tests)

---

### 2.4 Turn Triggering Mechanism

**Priority:** P0
**Dependencies:** 2.3
**Effort:** Medium
**Status:** COMPLETE

Implement turn triggering per spec section 8.

- [x] Implement trigger policy:
  - `determineTriggerPolicy()` in inject.ts checks message kind and meta.triggerTurn
  - DMs default to `triggerTurn=true`, broadcasts/claims default to `false`
  - Explicit `meta.triggerTurn` overrides default

- [x] Implement coalescing (spec section 8.2):
  - `TurnTrigger` class tracks pending runs per member (`projectId:memberId`)
  - Checks `getActiveRunForSession()` for active `agentchat.inbox` runs
  - Returns `{ coalesced: true }` if run already in progress

- [x] Implement rate limiting:
  - `maxTurnsPerMinute` configurable (default: 10)
  - Tracks timestamps per member, filters to last 60s
  - Returns `{ rateLimited: true }` if exceeded

- [x] Implement inbox context building (spec section 8.3):
  - `InboxContextBuilder.buildAndConsume()` drains unconsumed inbox
  - Formats with guard prefix: `# [agentchat] dm from {agent} (msg {id}):`
  - Marks entries consumed after formatting
  - Handles content truncation for large messages

**Files created:**
- `packages/control-plane/src/agentchat/trigger.ts` (TurnTrigger class)
- `packages/control-plane/src/agentchat/inbox-context.ts` (InboxContextBuilder class)
- `packages/control-plane/src/tests/trigger.test.ts` (10 tests)

---

## Phase 3: Message Operations (P1)

**Status:** COMPLETE
**Dependencies:** Phase 2 must be complete

### 3.1 Internal Roster Tool Surface

**Priority:** P1
**Dependencies:** 2.1, 2.2, 2.3
**Effort:** Medium
**Status:** COMPLETE

Expose agentchat operations as tools available to roster members (spec section 10.1).

- [x] Define tool schemas:
  ```typescript
  // agentchat.broadcast
  {
    content: string;
    kind?: 'chat' | 'status';  // default: 'chat'
    triggerTurn?: boolean;     // default: false for broadcast
    meta?: Record<string, unknown>;
  }

  // agentchat.dm
  {
    toMemberId: string;
    content: string;
    triggerTurn?: boolean;  // default: true for DM
    meta?: Record<string, unknown>;
  }

  // agentchat.claim
  {
    path: string;
    scope: 'file' | 'directory';
    ttl?: number;    // seconds
    note?: string;
    force?: boolean;
  }

  // agentchat.release
  {
    path: string;
    force?: boolean;
  }
  ```

- [x] Register tools with run context via internal tool execution endpoint
- [x] Ensure `fromAgent` is derived from authenticated context (never from tool input)
- [x] Add content validation:
  - Non-empty content
  - Max 50KB per message

**Files created:**
- `packages/control-plane/src/agentchat/tools.ts` - Tool schemas, handlers, dispatcher
- `packages/control-plane/src/agentchat/tools.test.ts` - 40+ unit tests

**Tool Execution Endpoint:**
- `POST /projects/:projectId/agentchat/tools/execute` - Internal endpoint for tool execution
  - Derives `MemberContext` from `sessionId` by looking up roster member
  - CRITICAL SECURITY: memberId is never taken from request body
  - Accepts: `{ sessionId, toolName, input }`
  - Returns: `{ toolName, memberId, projectId, result }`
- `GET /projects/:projectId/agentchat/tools` - List available tool definitions

---

### 3.2 Message Validation and Content Handling

**Priority:** P1
**Dependencies:** 3.1
**Effort:** Small
**Status:** COMPLETE

Implement message validation per spec section 6.2.

- [x] Validate message content:
  - Non-empty
  - Max 50KB
  - UTF-8

- [x] Implement message size handling for injection:
  - Define `maxInjectChars` (configurable, default: 8000)
  - If content exceeds limit, truncate with marker (already in inject.ts)

- [x] Path validation for claims:
  - No traversal (..)
  - No absolute paths
  - Canonicalize separators

- [x] TTL validation (1 second to 24 hours)
- [x] Member ID validation
- [x] Claim scope validation

**Files created:**
- `packages/control-plane/src/agentchat/validation.ts`
- `packages/control-plane/src/agentchat/validation.test.ts` - 25+ unit tests

---

## Phase 4: Claims System (P1)

**Status:** COMPLETE
**Dependencies:** Phase 2 (2.1) and Phase 3 (3.1) must be complete

### 4.1 Claims Implementation

**Priority:** P1
**Dependencies:** 2.1, 3.1
**Effort:** Medium
**Status:** COMPLETE

Implement advisory claims per spec section 9.

- [x] Implement claim creation:
  - Validate path (no traversal, no absolute paths)
  - Canonicalize path separators
  - Insert claim row
  - Emit `kind="claim"` broadcast message (non-triggering)

- [x] Implement claim release:
  - Remove claim row
  - Emit `kind="release"` broadcast message (non-triggering)

- [x] Implement claim lookup:
  - Query by channel
  - Query by path
  - Include expiration check

- [x] Add TTL expiration (optional):
  - Set `expires_at` on claim creation
  - Periodic cleanup of expired claims

**Implementation artifacts:**
- Types defined in `packages/control-plane/src/agentchat/types.ts`
- Database schema in `packages/control-plane/src/db/migrations/026-agentchat.ts`
- Repository CRUD in `packages/control-plane/src/db/repositories/agentchat-repository.ts`
- Bridge claim/release methods in `packages/control-plane/src/agentchat/bridge.ts`
- Path validation in `packages/control-plane/src/agentchat/validation.ts`
- Tool definitions in `packages/control-plane/src/agentchat/tools.ts`
- Admin routes in `packages/control-plane/src/admin-router/agentchat.ts`
- Tests in `packages/control-plane/src/agentchat/tools.test.ts` and `packages/control-plane/src/agentchat/validation.test.ts`

---

## Phase 5: Admin API (P1)

**Status:** COMPLETE
**Dependencies:** Phases 2, 3, 4 must be complete

### 5.1 Admin Agentchat Endpoints

**Priority:** P1
**Dependencies:** 2.1, 3.1, 4.1
**Effort:** Medium
**Status:** COMPLETE

Implement admin-facing HTTP API per spec section 10.2.

- [x] `POST /admin/projects/:projectId/agentchat/messages`
  - Send broadcast or DM
  - Admin auth required
  - Body: `{ content, kind?, toAgent?, triggerTurn?, meta? }`
  - Admin can specify `fromAgent` (audited)

- [x] `GET /admin/projects/:projectId/agentchat/messages`
  - List messages for channel
  - Query params: `limit`, `after`, `kind`

- [x] `GET /admin/projects/:projectId/agentchat/agents`
  - List agents for channel
  - Include active/inactive status

- [x] `GET /admin/projects/:projectId/agentchat/claims`
  - List active claims for channel

- [x] `POST /admin/projects/:projectId/agentchat/claims`
  - Create a new claim
  - Body: `{ agentId, path, scope, note?, ttlSeconds? }`

- [x] `DELETE /admin/projects/:projectId/agentchat/claims`
  - Release an existing claim
  - Body: `{ path }`

- [x] `POST /admin/projects/:projectId/agentchat/sync`
  - Manual trigger of roster-to-agent sync
  - Manual trigger of delivery retry

**Files created:**
- `packages/control-plane/src/admin-router/agentchat.ts`
- `packages/control-plane/src/admin-router.ts` (modified - registered routes, added agentchatBridge and agentchatRepo to AdminRouterDeps)

---

## Phase 6: Lifecycle Hooks (P1)

**Status:** COMPLETE
**Dependencies:** Phase 2 must be complete

### 6.1 Roster Change Hooks

**Priority:** P1
**Dependencies:** 2.1
**Effort:** Small
**Status:** COMPLETE

Wire up roster changes to bridge sync (spec section 12).

- [x] On roster member upsert/state change:
  - Call `bridge.syncRosterToAgents(projectId)`

- [x] On session creation/activation:
  - Wake delivery loop (or rely on polling)
  - Attempt pending deliveries for that member

- [x] Added `ProjectRosterCallbacks` interface to repository-interfaces.ts:
  - `onRosterChanged(projectId: string): void` callback
  - `setCallbacks(callbacks: ProjectRosterCallbacks): void` method on repository interface

- [x] Implemented in `ProjectRosterRepositoryDb`:
  - `setCallbacks()` method stores callbacks
  - `onRosterChanged` callback invoked after successful roster updates (after COMMIT)

**Files modified:**
- `packages/control-plane/src/repository-interfaces.ts`
- `packages/control-plane/src/db/repositories/project-roster-repository.ts`

---

### 6.2 Bridge Initialization

**Priority:** P1
**Dependencies:** 2.1, 2.2, 6.1
**Effort:** Small
**Status:** COMPLETE

Initialize bridge on control-plane startup.

- [x] Create bridge instance in CP main (index.ts)
- [x] Exported `AgentchatRepositoryDb` from `db/repositories/index.ts` and `db/index.ts`
- [x] Initialize `AgentchatBridge` with `agentchatRepo` and `projectRosters`
- [x] Wire up roster callbacks to call `agentchatBridge.syncRosterToAgents(projectId)`
- [x] Add `agentchatBridge` and `agentchatRepo` to `createAdminRouter` dependencies
- [x] All tests pass (139/139)

**Files modified:**
- `packages/control-plane/src/index.ts`
- `packages/control-plane/src/db/repositories/index.ts`
- `packages/control-plane/src/db/index.ts`

**Implementation artifacts:**
- `ProjectRosterCallbacks` interface in `packages/control-plane/src/repository-interfaces.ts`
- `setCallbacks()` implementation in `packages/control-plane/src/db/repositories/project-roster-repository.ts`
- Bridge initialization and callback wiring in `packages/control-plane/src/index.ts`

---

## Phase 7: Testing (P0 for core, P1 for comprehensive)

**Status:** MOSTLY COMPLETE
**Dependencies:** Varies by component

### 7.1 Unit Tests

**Priority:** P0 (core paths)
**Dependencies:** Varies by component
**Effort:** Medium
**Status:** COMPLETE - 200+ tests across all components

- [x] `agentchat-repository.test.ts` - 59 tests for CRUD operations (agents, messages, deliveries, claims, inbox)
- [x] `agentchat-bridge.test.ts` - 38 tests for sync logic, broadcast, DM, claims, release, security
- [x] `delivery-loop.test.ts` - 17 tests for polling, retry, backoff behavior
- [x] `inject.test.ts` - 11 tests for idempotency, deduplication, session lookup
- [x] `trigger.test.ts` - 10 tests for policy, coalescing, rate limits
- [x] `tools.test.ts` - 41 tests for tool schemas, handlers, dispatch, validation
- [x] `validation.test.ts` - 56 tests for content, path, TTL, member ID validation
- [x] `channel.test.ts` - 19 tests for canonicalization, target parsing

**Note:** Unit tests that require SQLite (repository, bridge) run via `bun run test` with Node's test runner. Tests without SQLite dependency can also run via `bun test` directly.

### 7.2 Integration Tests

**Priority:** P1
**Dependencies:** All Phase 1-5
**Effort:** Medium
**Status:** COMPLETE

- [x] End-to-end DM delivery test
- [x] End-to-end broadcast test
- [x] Injection idempotency test (covered in inject.test.ts)
- [x] Turn triggering and coalescing test (covered in trigger.test.ts)
- [x] Claims lifecycle test (covered in bridge.test.ts)

---

## Phase 8: Documentation (P2)

**Status:** COMPLETE
**Dependencies:** All implementation complete

### 8.1 Internal Documentation

**Priority:** P2
**Dependencies:** All implementation
**Effort:** Small
**Status:** COMPLETE

- [x] Update inline code comments - All agentchat files have comprehensive inline comments
- [x] Add JSDoc to public interfaces - All types, interfaces, classes, and functions documented
- [x] Document configuration options - Constants documented inline with defaults and spec references

**Documentation artifacts:**
- All files in `src/agentchat/` have file-level JSDoc explaining purpose and spec references
- All interfaces and types have property-level documentation
- All public methods have JSDoc with @param and @returns
- Configuration constants documented with defaults (e.g., DEFAULT_POLL_INTERVAL_MS, DEFAULT_MAX_INJECT_CHARS)
- Security notes included for critical sections (identity derivation, fromAgent handling)

---

## Dependency Graph

```
Phase 1 (Foundation) - P0
  1.1 Schema ─────────────┐
  1.2 Repository ─────────┼──┐
  1.3 Channel Util ───────┘  │
                             │
Phase 2 (Core Bridge) - P0   │
  2.1 Bridge Core ───────────┤
  2.2 Delivery Loop ─────────┤
  2.3 Injection API ─────────┤
  2.4 Turn Triggering ───────┤
                             │
Phase 3 (Messages) - P1      │
  3.1 Tool Surface ──────────┤
  3.2 Validation ────────────┤
                             │
Phase 4 (Claims) - P1        │
  4.1 Claims ────────────────┤
                             │
Phase 5 (Admin API) - P1     │
  5.1 Endpoints ─────────────┤
                             │
Phase 6 (Lifecycle) - P1     │
  6.1 Roster Hooks ──────────┤
  6.2 Initialization ────────┘

Phase 7 (Testing) [Parallel with implementation]
  7.1 Unit Tests (P0)
  7.2 Integration Tests (P1)

Phase 8 (Documentation) [Final]
  8.1 Internal Docs (P2)
```

---

## Critical Path

The following tasks are on the critical path and must be completed in order:

1. **1.1 Schema** - Nothing else works without the database tables
2. **1.2 Repository** - All data access depends on this
3. **2.1 Bridge Core** - Central integration component
4. **2.3 Injection API** - Required for message delivery
5. **2.4 Turn Triggering** - Required for agent response behavior
6. **3.1 Tool Surface** - Required for roster members to send messages
7. **6.2 Initialization** - Required for production deployment

---

## Implementation Order (Recommended)

1. **Sprint 1 (Foundation + Core):**
   - 1.1 Schema
   - 1.2 Repository
   - 1.3 Channel Util
   - 2.1 Bridge Core (basic)
   - 7.1 Unit tests for above

2. **Sprint 2 (Delivery + Triggering):**
   - 2.2 Delivery Loop
   - 2.3 Injection API
   - 2.4 Turn Triggering
   - 7.1 Unit tests for above

3. **Sprint 3 (Tools + Claims):**
   - 3.1 Tool Surface
   - 3.2 Validation
   - 4.1 Claims
   - 7.1 Unit tests for above

4. **Sprint 4 (API + Integration):**
   - 5.1 Admin Endpoints
   - 6.1 Roster Hooks
   - 6.2 Initialization
   - 7.2 Integration tests

5. **Sprint 5 (Polish):**
   - 8.1 Documentation
   - Bug fixes
   - Performance tuning

---

## Configuration Options

| Option | Default | Description |
|--------|---------|-------------|
| `AGENTCHAT_ROOT` | `~/.control-plane/agentchat` | Agentchat data directory |
| `AGENTCHAT_POLL_INTERVAL_MS` | `500` | Delivery loop poll interval |
| `AGENTCHAT_MAX_INJECT_CHARS` | `8000` | Max content chars for injection |
| `AGENTCHAT_MAX_TURNS_PER_MINUTE` | `10` | Rate limit per member |
| `AGENTCHAT_BUSY_TIMEOUT_MS` | `3000` | SQLite busy timeout |
| `AGENTCHAT_GUARD_PREFIX` | `# [agentchat] ` | Message prefix in context |

---

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Broadcast storm from runaway agents | Default `triggerTurn=false` for broadcasts; rate limiting |
| DB contention from CLI + server | WAL mode + busy timeout; backoff on SQLITE_BUSY |
| Message loss on crash | Delivery retry loop; persistent inbox |
| Identity spoofing | Derive sender from authenticated context; never trust input |
| Unbounded inbox growth | Periodic cleanup of consumed entries; message retention policy |

---

## Success Criteria

- [x] Two roster members can exchange DMs - Bridge.dm() creates messages and deliveries; tested in bridge.test.ts and integration tests
- [x] DM receipt triggers recipient turn (with coalescing) - TurnTrigger implements coalescing; tested in trigger.test.ts
- [x] Broadcasts are visible but don't trigger turns by default - Bridge.broadcast() with triggerTurn=false default; tested in tools.test.ts
- [x] Human can send message via CLI and roster member receives it - Admin API POST /agentchat/messages endpoint; tested in integration
- [x] Claims can be created/released and are visible to all members - Bridge.claim/release(); tested in bridge.test.ts and tools.test.ts
- [x] All unit tests pass - 200+ tests across all components (151 passing at integration level)
- [x] Integration test demonstrates full interaction flow - agentchat-delivery.test.js (12 tests)

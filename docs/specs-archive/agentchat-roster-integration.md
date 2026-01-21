# Agentchat ↔ Control-Plane Roster Integration Specification

**Version:** 1.0.0-draft
**Status:** Proposal
**Authors:** Claude
**Date:** 2026-01-20

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Problem Statement](#2-problem-statement)
3. [Goals and Non-Goals](#3-goals-and-non-goals)
4. [System Overview](#4-system-overview)
5. [Data Model Specification](#5-data-model-specification)
6. [API Specification](#6-api-specification)
7. [Protocol Specification](#7-protocol-specification)
8. [State Machines](#8-state-machines)
9. [Transport Layer](#9-transport-layer)
10. [Error Handling](#10-error-handling)
11. [Security Considerations](#11-security-considerations)
12. [Migration Strategy](#12-migration-strategy)
13. [Implementation Roadmap](#13-implementation-roadmap)
14. [Testing Strategy](#14-testing-strategy)
15. [Open Questions](#15-open-questions)
16. [Appendix](#16-appendix)

---

## 1. Executive Summary

This specification defines the integration between **agentchat** (a local-first multi-agent coordination CLI) and **control-plane's project roster system** (a role-based agent execution framework). The integration enables roster members to communicate with each other through agentchat's messaging infrastructure, providing:

- **Direct messaging** between roster members (coordinator → implementer)
- **Broadcast notifications** for work status updates
- **File claims coordination** to prevent conflicts during parallel work
- **Human observation and participation** via the agentchat CLI

The integration uses agentchat as a messaging transport layer while preserving both systems' architectural integrity.

---

## 2. Problem Statement

### Current State

**Control-plane roster members** can:
- Execute runs via ASP session backend
- Maintain session continuity across turns
- Be assigned roles with specific capabilities
- Track run history and status

**Roster members cannot**:
- Communicate directly with each other
- Coordinate file access during parallel work
- Receive real-time notifications from other members
- Be observed by humans during execution

### Gap Analysis

| Capability | agentchat | control-plane roster | Gap |
|------------|-----------|---------------------|-----|
| Inter-agent messaging | ✅ Broadcast + DM | ❌ None | Need bridge |
| File coordination | ✅ Advisory claims | ❌ Work item locks (different scope) | Complementary |
| Human participation | ✅ CLI tools | ❌ Admin UI only | Need CLI bridge |
| Real-time updates | ✅ Watch command | ✅ Session events | Need unification |
| Session continuity | ❌ Ephemeral presence | ✅ Full session tracking | Need mapping |

---

## 3. Goals and Non-Goals

### Goals

1. **G1**: Enable roster members to send broadcast messages to all other members in the same project
2. **G2**: Enable roster members to send direct messages to specific members
3. **G3**: Allow roster members to claim files/directories during work
4. **G4**: Allow humans to observe roster member communication via agentchat CLI
5. **G5**: Allow humans to send messages to roster members via agentchat CLI
6. **G6**: Preserve agentchat's safety guarantees (sanitization, guard prefixes)
7. **G7**: Maintain control-plane's session continuity model

### Non-Goals

1. **NG1**: Replace control-plane's session event system
2. **NG2**: Unify agentchat's SQLite with control-plane's SQLite
3. **NG3**: Provide cross-project messaging (each project is isolated)
4. **NG4**: Enforce file claims (remain advisory)
5. **NG5**: Real-time push notifications to roster members (polling-based)

---

## 4. System Overview

### Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              PROJECT: control-plane                          │
│                                                                              │
│  ┌─────────────────────────────────────────────────────────────────────────┐│
│  │                          PROJECT ROSTER                                 ││
│  │  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐     ││
│  │  │   coordinator    │  │   implementer    │  │    reviewer      │     ││
│  │  │   rm-coord-001   │  │   rm-impl-002    │  │   rm-rev-003     │     ││
│  │  │   Session: s-a   │  │   Session: s-b   │  │   Session: s-c   │     ││
│  │  │   State: active  │  │   State: active  │  │   State: active  │     ││
│  │  └────────┬─────────┘  └────────┬─────────┘  └────────┬─────────┘     ││
│  │           │                     │                     │                ││
│  └───────────┼─────────────────────┼─────────────────────┼────────────────┘│
│              │                     │                     │                 │
│              ▼                     ▼                     ▼                 │
│  ┌─────────────────────────────────────────────────────────────────────────┐│
│  │                    AGENTCHAT BRIDGE SERVICE                             ││
│  │                                                                          ││
│  │  ┌──────────────────────────────────────────────────────────────────┐  ││
│  │  │  AgentchatBridge                                                  │  ││
│  │  │  - Maps memberId ↔ agentchat agent                               │  ││
│  │  │  - Routes messages between systems                                │  ││
│  │  │  - Manages agentchat DB lifecycle                                 │  ││
│  │  └──────────────────────────────────────────────────────────────────┘  ││
│  │           │                                                             ││
│  │           ▼                                                             ││
│  │  ┌──────────────────────────────────────────────────────────────────┐  ││
│  │  │  Agentchat SQLite DB (~/.control-plane/agentchat/control-plane.db)│  ││
│  │  │                                                                    │  ││
│  │  │  agents:    rm-coord-001, rm-impl-002, rm-rev-003, human-luke    │  ││
│  │  │  messages:  #1 broadcast, #2 DM, #3 claim, ...                    │  ││
│  │  │  deliveries: pending/delivered/failed per recipient               │  ││
│  │  │  claims:    src/auth.ts → rm-impl-002                             │  ││
│  │  └──────────────────────────────────────────────────────────────────┘  ││
│  └─────────────────────────────────────────────────────────────────────────┘│
│              │                                                              │
│              │ HTTP API                                                     │
│              ▼                                                              │
│  ┌─────────────────────────────────────────────────────────────────────────┐│
│  │  NEW API ENDPOINTS                                                      ││
│  │                                                                          ││
│  │  POST /admin/projects/:projectId/agentchat/broadcast                    ││
│  │  POST /admin/projects/:projectId/agentchat/dm/:targetMemberId           ││
│  │  POST /admin/projects/:projectId/agentchat/claim                        ││
│  │  DELETE /admin/projects/:projectId/agentchat/claim                      ││
│  │  GET /admin/projects/:projectId/agentchat/messages                      ││
│  │  GET /admin/projects/:projectId/agentchat/agents                        ││
│  │  POST /admin/projects/:projectId/agentchat/sync                         ││
│  └─────────────────────────────────────────────────────────────────────────┘│
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
                              │
                              │ CLI
                              ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  HUMAN OBSERVER (Terminal)                                                   │
│                                                                              │
│  $ export AGENTCHAT_ROOT=~/.control-plane/agentchat                         │
│  $ export AGENTCHAT_CHANNEL=control-plane                                   │
│                                                                              │
│  $ agentchat register --id human-luke --transport ghostmux --target $PANE   │
│  ✓ Registered as human-luke                                                 │
│                                                                              │
│  $ agentchat who                                                            │
│  rm-coord-001   (online)  coordinator   Session s-a                         │
│  rm-impl-002    (online)  implementer   Session s-b                         │
│  rm-rev-003     (offline) reviewer      Session s-c                         │
│  human-luke     (online)  observer      ghostmux                            │
│                                                                              │
│  $ agentchat watch                                                          │
│  [CHAT #1 rm-coord-001]: Starting task analysis...                          │
│  [DM #2 rm-coord-001 → rm-impl-002]: Implement auth refactor                │
│  [CLAIM #3 rm-impl-002]: src/auth.ts (Refactoring auth)                     │
│                                                                              │
│  $ agentchat dm rm-impl-002 "Don't forget the tests"                        │
│  ✓ Message #4 sent                                                          │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Responsibility |
|-----------|---------------|
| **ProjectRoster** | Manages roster members, sessions, and run execution |
| **AgentchatBridge** | Bridges roster members to agentchat agents |
| **Agentchat DB** | Stores messages, deliveries, and claims |
| **New API Endpoints** | Expose messaging capabilities to roster members |
| **agentchat CLI** | Human interface for observation and participation |
| **ControlPlaneApiTransport** | New agentchat transport for delivering to CP sessions |

---

## 5. Data Model Specification

### 5.1. Identity Mapping

Each roster member maps to an agentchat agent:

```typescript
// Control-plane roster member (source of truth for identity)
interface WorkItemRosterMember {
  memberId: string;           // UUID, e.g., "rm-coord-001"
  roleName: string;           // e.g., "coordinator"
  persona: string;            // Display name, e.g., "Coordinator Agent"
  agentTarget: string;        // ASP target name
  model?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';
  backendKind?: 'asp' | 'mock' | 'playback';
  session: {
    activeSessionId: string | null;
    priorSessionIds?: string[];
  };
  state: 'active' | 'paused' | 'retired';
  createdAt: number;
  createdBy: ActorRef;
  updatedAt?: number;
  updatedBy?: ActorRef;
}

// Agentchat agent (derived from roster member)
interface AgentRow {
  channel: string;            // = projectId (e.g., "control-plane")
  id: string;                 // = memberId (e.g., "rm-coord-001")
  transport: string;          // "control-plane-api"
  target: string;             // "{projectId}/{memberId}"
  active: number;             // 1 if member.state === 'active', else 0
  registered_at: string;      // ISO8601, = member.createdAt
  updated_at: string;         // ISO8601, = member.updatedAt
  last_seen: string;          // ISO8601, = session.lastActivityAt
  deregistered_at: string | null;
  guard_prefix: string;       // "# [agentchat] "
  enter_policy: EnterPolicy;  // "never" for roster members
  max_inject_chars: number;   // 2000 (higher than default)
  metadata: string | null;    // JSON: AgentchatRosterMetadata
}

// Metadata stored in agentchat agent.metadata field
interface AgentchatRosterMetadata {
  source: 'roster';
  projectId: string;
  roleName: string;
  persona: string;
  agentTarget: string;
  sessionId: string | null;
}
```

### 5.2. Channel Mapping

```
agentchat channel = control-plane projectId
```

- Each project has one agentchat channel
- All roster members in that project share the channel
- Humans can join by registering with any unique agent ID

### 5.3. Message Mapping

```typescript
// Agentchat message (stored in agentchat DB)
interface MessageRow {
  id: number;                 // Auto-increment
  channel: string;            // projectId
  timestamp: string;          // ISO8601
  kind: MessageKind;          // 'chat' | 'dm' | 'claim' | 'release' | 'question' | 'status' | 'system'
  from_agent: string;         // memberId or human agent ID
  to_agent: string | null;    // null for broadcast, memberId for DM
  thread_id: string | null;   // Optional threading (future use)
  content: string;            // Message content
  meta: string | null;        // JSON metadata
}

// Message metadata for roster-originated messages
interface RosterMessageMeta {
  source: 'roster';
  runId?: string;             // If sent during a run
  sessionId?: string;         // Session that sent the message
  kind?: string;              // Run kind (e.g., 'triage', 'implement')
}
```

### 5.4. Delivery Mapping

```typescript
// Agentchat delivery (stored in agentchat DB)
interface DeliveryRow {
  message_id: number;
  channel: string;            // projectId
  to_agent: string;           // memberId
  status: DeliveryStatus;     // 'pending' | 'delivered' | 'failed'
  attempts: number;
  last_error: string | null;
  delivered_at: string | null;
}
```

**Delivery to roster members:**
- Status = 'delivered' when CP API acknowledges receipt
- Actual injection into session is async (via session event or context injection)
- Delivery does NOT guarantee the agent has processed the message

### 5.5. Claim Mapping

```typescript
// Agentchat claim (stored in agentchat DB)
interface ClaimRow {
  channel: string;            // projectId
  path: string;               // Canonical relative path (e.g., "src/auth.ts")
  scope: ClaimScope;          // 'file' | 'dir'
  agent_id: string;           // memberId
  claimed_at: string;         // ISO8601
  expires_at: string | null;  // ISO8601 or null (no expiry)
  note: string | null;        // Human-readable note
}
```

---

## 6. API Specification

### 6.1. Broadcast Message

Send a message to all active roster members.

```
POST /admin/projects/:projectId/agentchat/broadcast
```

**Request:**
```typescript
interface BroadcastRequest {
  content: string;            // Message content (required)
  fromMemberId: string;       // Sending member ID (required)
  kind?: MessageKind;         // Default: 'chat'
  meta?: Record<string, unknown>; // Additional metadata
  runId?: string;             // Associated run ID
}
```

**Response (201 Created):**
```typescript
interface BroadcastResponse {
  messageId: number;
  channel: string;
  timestamp: string;
  deliveryCount: number;
  delivery: {
    attempted: number;
    succeeded: number;
    failed: number;
    skipped: number;
  };
}
```

**Errors:**
- `400 Bad Request` - Invalid request body
- `404 Not Found` - Project or member not found
- `503 Service Unavailable` - Agentchat bridge not initialized

**Example:**
```bash
curl -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/agentchat/broadcast' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "content": "Starting task analysis for T-00123",
    "fromMemberId": "rm-coord-001",
    "runId": "run-abc-123"
  }'
```

### 6.2. Direct Message

Send a message to a specific roster member.

```
POST /admin/projects/:projectId/agentchat/dm/:targetMemberId
```

**Request:**
```typescript
interface DirectMessageRequest {
  content: string;            // Message content (required)
  fromMemberId: string;       // Sending member ID (required)
  meta?: Record<string, unknown>;
  runId?: string;
}
```

**Response (201 Created):**
```typescript
interface DirectMessageResponse {
  messageId: number;
  channel: string;
  timestamp: string;
  toAgent: string;
  delivered: boolean;
  error?: string;
}
```

**Errors:**
- `400 Bad Request` - Invalid request body
- `404 Not Found` - Project, sender, or target member not found
- `409 Conflict` - Target member is not active

**Example:**
```bash
curl -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/agentchat/dm/rm-impl-002' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "content": "Please implement the auth refactor in src/auth.ts",
    "fromMemberId": "rm-coord-001"
  }'
```

### 6.3. Create Claim

Claim a file or directory for exclusive work.

```
POST /admin/projects/:projectId/agentchat/claim
```

**Request:**
```typescript
interface CreateClaimRequest {
  path: string;               // Relative path (required)
  scope: 'file' | 'dir';      // Claim scope (required)
  memberId: string;           // Claiming member ID (required)
  ttl?: string;               // Duration string (e.g., "30m", "1h")
  note?: string;              // Human-readable note
  force?: boolean;            // Override existing claim (default: false)
}
```

**Response (201 Created):**
```typescript
interface CreateClaimResponse {
  claim: {
    path: string;
    scope: 'file' | 'dir';
    agentId: string;
    claimedAt: string;
    expiresAt: string | null;
    note: string | null;
  };
  messageId: number;          // Broadcast message announcing claim
  overrode?: {                // Present if force=true and claim existed
    previousOwner: string;
    previousClaimedAt: string;
  };
}
```

**Errors:**
- `400 Bad Request` - Invalid path or request body
- `404 Not Found` - Project or member not found
- `409 Conflict` - Path already claimed by another member (and force=false)

**Example:**
```bash
curl -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/agentchat/claim' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "path": "src/auth.ts",
    "scope": "file",
    "memberId": "rm-impl-002",
    "ttl": "30m",
    "note": "Refactoring authentication logic"
  }'
```

### 6.4. Release Claim

Release a previously held claim.

```
DELETE /admin/projects/:projectId/agentchat/claim
```

**Request:**
```typescript
interface ReleaseClaimRequest {
  path: string;               // Path to release (required)
  memberId: string;           // Releasing member ID (required)
  force?: boolean;            // Release even if owned by another (default: false)
}
```

**Response (200 OK):**
```typescript
interface ReleaseClaimResponse {
  released: boolean;
  messageId?: number;         // Broadcast message announcing release
  previousOwner?: string;     // If force=true and different owner
}
```

**Errors:**
- `400 Bad Request` - Invalid request body
- `404 Not Found` - Claim not found
- `403 Forbidden` - Claim owned by another member (and force=false)

### 6.5. Get Messages

Retrieve message history for the project channel.

```
GET /admin/projects/:projectId/agentchat/messages
```

**Query Parameters:**
- `last` (number) - Get last N messages (default: 50)
- `since` (string) - Get messages since ISO8601 timestamp
- `all` (boolean) - Get all messages (no limit)
- `kind` (string) - Filter by message kind
- `fromAgent` (string) - Filter by sender
- `toAgent` (string) - Filter by recipient (includes broadcasts)

**Response (200 OK):**
```typescript
interface GetMessagesResponse {
  messages: Array<{
    id: number;
    channel: string;
    timestamp: string;
    kind: MessageKind;
    fromAgent: string;
    toAgent: string | null;
    content: string;
    meta: Record<string, unknown> | null;
  }>;
  count: number;
}
```

### 6.6. Get Agents

Get all agents (roster members + humans) in the channel.

```
GET /admin/projects/:projectId/agentchat/agents
```

**Response (200 OK):**
```typescript
interface GetAgentsResponse {
  agents: Array<{
    id: string;
    channel: string;
    transport: string;
    target: string;
    active: boolean;
    presence: 'online' | 'offline';
    registeredAt: string;
    lastSeen: string;
    metadata: AgentchatRosterMetadata | Record<string, unknown> | null;
  }>;
  count: number;
}
```

### 6.7. Sync Deliveries

Retry pending and failed deliveries.

```
POST /admin/projects/:projectId/agentchat/sync
```

**Response (200 OK):**
```typescript
interface SyncResponse {
  attempted: number;
  succeeded: number;
  failed: number;
  skipped: number;
}
```

### 6.8. Get Claims

Get all active claims in the project.

```
GET /admin/projects/:projectId/agentchat/claims
```

**Query Parameters:**
- `memberId` (string) - Filter by owner
- `path` (string) - Filter by path prefix

**Response (200 OK):**
```typescript
interface GetClaimsResponse {
  claims: Array<{
    path: string;
    scope: 'file' | 'dir';
    agentId: string;
    claimedAt: string;
    expiresAt: string | null;
    note: string | null;
  }>;
  count: number;
}
```

---

## 7. Protocol Specification

### 7.1. Message Delivery Protocol

```
┌─────────────────┐         ┌─────────────────┐         ┌─────────────────┐
│  Roster Member  │         │ AgentchatBridge │         │   Agentchat DB  │
│    (Sender)     │         │                 │         │                 │
└────────┬────────┘         └────────┬────────┘         └────────┬────────┘
         │                           │                           │
         │ POST /agentchat/broadcast │                           │
         │ ─────────────────────────>│                           │
         │                           │                           │
         │                           │ createBroadcastMessage()  │
         │                           │ ─────────────────────────>│
         │                           │                           │
         │                           │ <─────────────────────────│
         │                           │     MessageRow            │
         │                           │                           │
         │                           │ attemptImmediateDelivery()│
         │                           │ ─────────────────────────>│
         │                           │                           │
         │                           │      For each recipient:  │
         │                           │      ┌────────────────────┤
         │                           │      │                    │
         │                           │      │  getAgent()        │
         │                           │      │  prepareMessage()  │
         │                           │      │  transport.send()  │
         │                           │      │  markDelivery...() │
         │                           │      │                    │
         │                           │      └────────────────────┤
         │                           │                           │
         │                           │ <─────────────────────────│
         │                           │     SyncSummary           │
         │                           │                           │
         │ <─────────────────────────│                           │
         │   BroadcastResponse       │                           │
         │                           │                           │
```

### 7.2. Message Injection Protocol (to Roster Member Session)

When a message is delivered to a roster member, the ControlPlaneApiTransport calls an internal API:

```
┌─────────────────┐         ┌─────────────────┐         ┌─────────────────┐
│ ControlPlane    │         │ Session Event   │         │  Roster Member  │
│ ApiTransport    │         │ Hub             │         │  Session        │
└────────┬────────┘         └────────┬────────┘         └────────┬────────┘
         │                           │                           │
         │ POST /internal/sessions/  │                           │
         │ {sessionId}/inject        │                           │
         │ ─────────────────────────>│                           │
         │                           │                           │
         │                           │ emit('agentchat.message', │
         │                           │       payload)            │
         │                           │ ─────────────────────────>│
         │                           │                           │
         │                           │ (Session processes msg    │
         │                           │  in next turn context)    │
         │                           │                           │
         │ <─────────────────────────│                           │
         │   { ok: true }            │                           │
         │                           │                           │
```

### 7.3. Message Flow: Roster → Roster

```
Coordinator                AgentchatBridge              Implementer
    │                            │                           │
    │ POST broadcast             │                           │
    │ "Delegating auth task"     │                           │
    │───────────────────────────>│                           │
    │                            │                           │
    │                            │ Store in agentchat DB     │
    │                            │                           │
    │                            │ Deliver to implementer    │
    │                            │ via ControlPlaneApiTrans  │
    │                            │──────────────────────────>│
    │                            │                           │
    │                            │                           │ (Message queued
    │                            │                           │  for next turn)
    │                            │                           │
    │<───────────────────────────│                           │
    │  { messageId: 1 }          │                           │
    │                            │                           │
```

### 7.4. Message Flow: Human → Roster

```
Human (CLI)              AgentchatBridge              Implementer
    │                            │                           │
    │ agentchat dm               │                           │
    │ rm-impl-002                │                           │
    │ "Check the tests"          │                           │
    │                            │                           │
    │ (CLI writes to DB          │                           │
    │  via agentchat lib)        │                           │
    │───────────────────────────>│                           │
    │                            │                           │
    │                            │ (Bridge monitors DB or    │
    │                            │  receives trigger)        │
    │                            │                           │
    │                            │ Deliver via transport     │
    │                            │──────────────────────────>│
    │                            │                           │
    │                            │                           │ (Message queued)
    │                            │                           │
```

---

## 8. State Machines

### 8.1. Roster Member ↔ Agentchat Agent Sync State

```
                    ┌────────────────────────────────┐
                    │                                │
                    ▼                                │
            ┌───────────────┐                        │
            │   UNSYNCED    │                        │
            │               │                        │
            │ Member exists │                        │
            │ No agent row  │                        │
            └───────┬───────┘                        │
                    │                                │
                    │ syncMemberToAgentchat()        │
                    │                                │
                    ▼                                │
            ┌───────────────┐                        │
            │    SYNCED     │                        │
            │               │                        │
            │ Agent row     │                        │
            │ matches member│                        │
            └───────┬───────┘                        │
                    │                                │
        ┌───────────┼───────────┐                    │
        │           │           │                    │
        ▼           ▼           ▼                    │
   ┌─────────┐ ┌─────────┐ ┌─────────┐              │
   │ Member  │ │ Member  │ │ Member  │              │
   │ Updated │ │ Paused  │ │ Retired │              │
   └────┬────┘ └────┬────┘ └────┬────┘              │
        │           │           │                    │
        │           │           │                    │
        │           │           │ deregisterAgent()  │
        │           │           │ ──────────────────>│
        │           │           │                    │
        │           │ setActive(0)                   │
        │           │ ─────────────────────────────> │
        │           │                                │
        │ updateAgent()                              │
        │ ────────────────────────────────────────>  │
        │                                            │
        └────────────────────────────────────────────┘
```

### 8.2. Message Delivery State

```
                ┌───────────────┐
                │    CREATED    │
                │               │
                │ Message in DB │
                │ Delivery rows │
                │ status=pending│
                └───────┬───────┘
                        │
                        │ attemptDelivery()
                        │
            ┌───────────┴───────────┐
            │                       │
            ▼                       ▼
    ┌───────────────┐       ┌───────────────┐
    │   DELIVERED   │       │    FAILED     │
    │               │       │               │
    │ status=       │       │ status=failed │
    │ delivered     │       │ attempts++    │
    │ delivered_at  │       │ last_error    │
    │ set           │       │               │
    └───────────────┘       └───────┬───────┘
                                    │
                                    │ syncDeliveries()
                                    │ (retry)
                                    │
                            ┌───────┴───────┐
                            │               │
                            ▼               ▼
                    ┌───────────┐   ┌───────────────┐
                    │ DELIVERED │   │ FAILED (again)│
                    └───────────┘   └───────────────┘
```

### 8.3. Claim Lifecycle State

```
                ┌───────────────┐
                │   NO CLAIM    │
                │               │
                │ Path not      │
                │ claimed       │
                └───────┬───────┘
                        │
                        │ createClaim()
                        │
                        ▼
                ┌───────────────┐
                │    CLAIMED    │◄──────────────┐
                │               │               │
                │ claim row     │               │
                │ exists        │               │
                │               │               │
                └───────┬───────┘               │
                        │                       │
        ┌───────────────┼───────────────┐       │
        │               │               │       │
        ▼               ▼               ▼       │
┌───────────────┐ ┌───────────┐ ┌───────────┐   │
│   RELEASED    │ │  EXPIRED  │ │ OVERRIDDEN│   │
│               │ │           │ │           │   │
│ releaseClaim()│ │ TTL passed│ │ force=true│───┘
│               │ │           │ │ new owner │
└───────────────┘ └───────────┘ └───────────┘
        │               │
        │               │ cleanupExpiredClaims()
        │               │
        └───────┬───────┘
                │
                ▼
        ┌───────────────┐
        │   NO CLAIM    │
        └───────────────┘
```

---

## 9. Transport Layer

### 9.1. ControlPlaneApiTransport Implementation

New transport added to agentchat for delivering messages to control-plane sessions:

```typescript
// File: agentchat/packages/shared/src/transports/control-plane-api.ts

import type { Transport } from '../transport.ts';

export interface ControlPlaneApiTransportConfig {
  baseUrl: string;            // e.g., "http://127.0.0.1:18420"
  token: string;              // CP_TOKEN for authentication
  timeout?: number;           // Request timeout in ms (default: 5000)
}

export class ControlPlaneApiTransport implements Transport {
  readonly name = 'control-plane-api';

  private baseUrl: string;
  private token: string;
  private timeout: number;

  constructor(config: ControlPlaneApiTransportConfig) {
    this.baseUrl = config.baseUrl;
    this.token = config.token;
    this.timeout = config.timeout ?? 5000;
  }

  /**
   * Send a message to a roster member's session.
   *
   * Target format: "{projectId}/{memberId}"
   *
   * The message is delivered via control-plane's internal session
   * injection mechanism. The receiving session will see the message
   * as an agentchat event in its context.
   */
  async send(target: string, message: string, opts?: { enter?: boolean }): Promise<void> {
    const [projectId, memberId] = target.split('/');
    if (!projectId || !memberId) {
      throw new Error(`Invalid target format: ${target}. Expected: projectId/memberId`);
    }

    const response = await fetch(
      `${this.baseUrl}/internal/agentchat/inject`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-cp-token': this.token,
        },
        body: JSON.stringify({
          projectId,
          memberId,
          message,
          trigger: opts?.enter ?? false,
        }),
        signal: AbortSignal.timeout(this.timeout),
      }
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Control plane delivery failed (${response.status}): ${error}`);
    }
  }

  /**
   * Validate that a target is reachable.
   */
  async validate(target: string): Promise<boolean> {
    const [projectId, memberId] = target.split('/');
    if (!projectId || !memberId) {
      return false;
    }

    try {
      const response = await fetch(
        `${this.baseUrl}/admin/projects/${projectId}/roster`,
        {
          headers: { 'x-cp-token': this.token },
          signal: AbortSignal.timeout(this.timeout),
        }
      );

      if (!response.ok) return false;

      const data = await response.json() as { roster?: { members: Array<{ memberId: string }> } };
      return data.roster?.members.some(m => m.memberId === memberId) ?? false;
    } catch {
      return false;
    }
  }
}
```

### 9.2. Transport Registration

```typescript
// File: control-plane/packages/control-plane/src/agentchat-bridge.ts

import { ControlPlaneApiTransport } from '@agentchat/shared';
import { registerTransport } from '@agentchat/shared';

export function initializeAgentchatTransport(config: {
  baseUrl: string;
  token: string;
}): void {
  const transport = new ControlPlaneApiTransport({
    baseUrl: config.baseUrl,
    token: config.token,
  });

  registerTransport(transport);
}
```

---

## 10. Error Handling

### 10.1. Error Codes

```typescript
enum AgentchatIntegrationErrorCode {
  // Validation errors (400)
  INVALID_REQUEST = 'INVALID_REQUEST',
  INVALID_PATH = 'INVALID_PATH',
  INVALID_MEMBER_ID = 'INVALID_MEMBER_ID',

  // Not found errors (404)
  PROJECT_NOT_FOUND = 'PROJECT_NOT_FOUND',
  MEMBER_NOT_FOUND = 'MEMBER_NOT_FOUND',
  MESSAGE_NOT_FOUND = 'MESSAGE_NOT_FOUND',
  CLAIM_NOT_FOUND = 'CLAIM_NOT_FOUND',

  // Conflict errors (409)
  CLAIM_CONFLICT = 'CLAIM_CONFLICT',
  MEMBER_NOT_ACTIVE = 'MEMBER_NOT_ACTIVE',
  TARGET_NOT_ACTIVE = 'TARGET_NOT_ACTIVE',

  // Authorization errors (403)
  CLAIM_NOT_OWNED = 'CLAIM_NOT_OWNED',

  // Internal errors (500)
  BRIDGE_NOT_INITIALIZED = 'BRIDGE_NOT_INITIALIZED',
  DELIVERY_FAILED = 'DELIVERY_FAILED',
  DATABASE_ERROR = 'DATABASE_ERROR',
}
```

### 10.2. Error Response Format

```typescript
interface AgentchatErrorResponse {
  error: {
    code: AgentchatIntegrationErrorCode;
    message: string;
    details?: {
      field?: string;
      expected?: string;
      actual?: string;
      conflictingAgent?: string;
      conflictingPath?: string;
    };
  };
}
```

### 10.3. Error Recovery Strategies

| Error | Recovery Strategy |
|-------|-------------------|
| `DELIVERY_FAILED` | Retry via `/agentchat/sync` endpoint |
| `MEMBER_NOT_ACTIVE` | Wait for member to become active, or use different member |
| `CLAIM_CONFLICT` | Check existing claim, negotiate with owner, or use force=true |
| `BRIDGE_NOT_INITIALIZED` | Check control-plane configuration, restart service |
| `DATABASE_ERROR` | Check SQLite file permissions, disk space |

### 10.4. Delivery Failure Handling

```typescript
// Delivery failure reasons and handling
enum DeliveryFailureReason {
  RECIPIENT_INACTIVE = 'recipient_inactive',     // Don't retry until active
  SESSION_NOT_FOUND = 'session_not_found',       // Retry after session created
  TRANSPORT_ERROR = 'transport_error',           // Retry with backoff
  TIMEOUT = 'timeout',                           // Retry immediately
  UNKNOWN = 'unknown',                           // Retry with backoff
}

interface DeliveryFailureHandler {
  shouldRetry(reason: DeliveryFailureReason, attempts: number): boolean;
  getRetryDelay(reason: DeliveryFailureReason, attempts: number): number;
}

const defaultHandler: DeliveryFailureHandler = {
  shouldRetry(reason, attempts) {
    if (reason === 'recipient_inactive') return false;
    if (attempts >= 5) return false;
    return true;
  },

  getRetryDelay(reason, attempts) {
    const baseDelay = reason === 'timeout' ? 100 : 1000;
    return Math.min(baseDelay * Math.pow(2, attempts), 30000);
  },
};
```

---

## 11. Security Considerations

### 11.1. Authentication

- All API endpoints require `x-cp-token` header
- Human CLI users must have access to agentchat DB file (filesystem permissions)
- Internal injection endpoint (`/internal/agentchat/inject`) only accessible from localhost

### 11.2. Authorization

| Operation | Who Can Perform |
|-----------|-----------------|
| Broadcast | Any active roster member |
| DM | Any active roster member or human agent |
| Create claim | Any active roster member |
| Release claim | Owner, or anyone with force=true |
| Read messages | Anyone with project access |
| Read agents | Anyone with project access |

### 11.3. Input Validation

All inputs are validated before processing:

```typescript
// Path validation (claims)
function validateClaimPath(path: string): void {
  // Must be relative
  if (path.startsWith('/')) {
    throw new ValidationError('Path must be relative');
  }

  // No parent directory traversal
  if (path.includes('..')) {
    throw new ValidationError('Path cannot contain ..');
  }

  // Normalize slashes
  if (path.includes('\\')) {
    throw new ValidationError('Use forward slashes only');
  }

  // Reasonable length
  if (path.length > 500) {
    throw new ValidationError('Path too long');
  }
}

// Message content validation
function validateMessageContent(content: string): void {
  // Non-empty
  if (!content || content.trim().length === 0) {
    throw new ValidationError('Content cannot be empty');
  }

  // Reasonable length
  if (content.length > 50000) {
    throw new ValidationError('Content too long (max 50KB)');
  }
}
```

### 11.4. Message Sanitization

All messages delivered to terminals are sanitized (this is agentchat's existing behavior):

```typescript
function sanitizeForInjection(content: string): string {
  return content
    // Replace newlines with visible marker
    .replace(/\r\n|\n|\r/g, ' ⏎ ')
    // Remove ANSI escape sequences
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    // Remove control characters (except tab)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    // Trim trailing whitespace
    .trimEnd();
}
```

---

## 12. Migration Strategy

### 12.1. Database Initialization

On first use, the agentchat bridge creates necessary infrastructure:

```typescript
async function initializeProjectChannel(projectId: string): Promise<void> {
  const dbPath = getAgentchatDbPath(projectId);

  // Create directory if needed
  await fs.mkdir(path.dirname(dbPath), { recursive: true });

  // Initialize agentchat DB with migrations
  const db = openDatabase({ dbPath, runMigrations: true });

  // Sync existing roster members to agents
  const roster = projectRosters.getRoster(projectId);
  if (roster) {
    for (const member of roster.members) {
      await syncMemberToAgentchat(db, projectId, member);
    }
  }
}
```

### 12.2. Roster Member Sync Hooks

Add hooks to roster operations to keep agentchat in sync:

```typescript
// Hook: After roster member created/updated
function onRosterMemberUpserted(projectId: string, member: WorkItemRosterMember): void {
  const db = getAgentchatDb(projectId);
  if (!db) return; // Bridge not initialized for this project

  syncMemberToAgentchat(db, projectId, member);
}

// Hook: After roster member state changed
function onRosterMemberStateChanged(
  projectId: string,
  memberId: string,
  newState: RosterMemberState
): void {
  const db = getAgentchatDb(projectId);
  if (!db) return;

  if (newState === 'retired') {
    deregisterAgent(db, projectId, memberId, { releaseClaims: true });
  } else if (newState === 'paused') {
    // Mark inactive but don't deregister
    setAgentActive(db, projectId, memberId, false);
  } else if (newState === 'active') {
    setAgentActive(db, projectId, memberId, true);
  }
}
```

### 12.3. Backward Compatibility

- Existing roster functionality unchanged
- Agentchat integration is opt-in per project
- No changes to existing API contracts
- New endpoints are additive

---

## 13. Implementation Roadmap

### Phase 1: Foundation (Week 1-2)

**Deliverables:**
1. `AgentchatBridge` class with DB management
2. `ControlPlaneApiTransport` implementation
3. Roster member ↔ agent sync logic
4. Database path configuration

**Dependencies:** None

**Files to create/modify:**
```
packages/control-plane/src/agentchat-bridge.ts      (new)
packages/control-plane/src/agentchat-transport.ts   (new)
agentchat/packages/shared/src/transports/           (new dir)
agentchat/packages/shared/src/transports/control-plane-api.ts (new)
```

**Acceptance criteria:**
- [ ] AgentchatBridge initializes DB for a project
- [ ] Roster members automatically sync to agentchat agents
- [ ] ControlPlaneApiTransport can deliver messages

### Phase 2: Core API Endpoints (Week 2-3)

**Deliverables:**
1. `POST /agentchat/broadcast` endpoint
2. `POST /agentchat/dm/:targetMemberId` endpoint
3. `GET /agentchat/messages` endpoint
4. `GET /agentchat/agents` endpoint

**Dependencies:** Phase 1

**Files to create/modify:**
```
packages/control-plane/src/admin-router/agentchat.ts (new)
packages/control-plane/src/admin-router/index.ts    (modify)
```

**Acceptance criteria:**
- [ ] Broadcast messages delivered to all active members
- [ ] DM messages delivered to specific member
- [ ] Message history retrievable via API
- [ ] Agent list includes roster members and their status

### Phase 3: Claims System (Week 3-4)

**Deliverables:**
1. `POST /agentchat/claim` endpoint
2. `DELETE /agentchat/claim` endpoint
3. `GET /agentchat/claims` endpoint
4. Claim conflict detection

**Dependencies:** Phase 2

**Files to modify:**
```
packages/control-plane/src/admin-router/agentchat.ts (extend)
```

**Acceptance criteria:**
- [ ] Claims can be created with TTL
- [ ] Claim conflicts detected and reported
- [ ] Claims can be released by owner
- [ ] Force override works with proper audit trail

### Phase 4: Session Injection (Week 4-5)

**Deliverables:**
1. Internal injection endpoint
2. Session event for agentchat messages
3. Context injection for ASP backend

**Dependencies:** Phase 2

**Files to create/modify:**
```
packages/control-plane/src/internal-router/agentchat.ts (new)
packages/control-plane/src/event-hub.ts             (modify)
packages/control-plane/src/session-backends/asp.ts  (modify)
```

**Acceptance criteria:**
- [ ] Messages injected into session context
- [ ] ASP backend receives agentchat messages
- [ ] Messages visible in session event stream

### Phase 5: Human CLI Integration (Week 5-6)

**Deliverables:**
1. Documentation for CLI usage
2. `agentchat init-project` command (optional convenience)
3. Integration tests with human participation

**Dependencies:** Phase 4

**Files to create:**
```
docs/guides/agentchat-roster-integration.md         (new)
tests/integration/agentchat-human-flow.test.ts      (new)
```

**Acceptance criteria:**
- [ ] Humans can register as agents in project channel
- [ ] Humans can send messages to roster members
- [ ] Humans can observe roster member communication
- [ ] Documentation complete and accurate

### Phase 6: Testing & Hardening (Week 6-7)

**Deliverables:**
1. Unit tests for all new code
2. Integration tests for full flows
3. Error handling verification
4. Performance benchmarks

**Dependencies:** Phase 5

**Acceptance criteria:**
- [ ] >90% code coverage for new code
- [ ] All error paths tested
- [ ] Concurrent access tested
- [ ] Performance within acceptable bounds

---

## 14. Testing Strategy

### 14.1. Unit Tests

```typescript
// Test: AgentchatBridge initialization
describe('AgentchatBridge', () => {
  it('should create DB for new project', async () => {
    const bridge = new AgentchatBridge({ stateDir: tmpDir });
    await bridge.initializeProject('test-project');

    expect(fs.existsSync(path.join(tmpDir, 'agentchat', 'test-project.db'))).toBe(true);
  });

  it('should sync roster members to agents', async () => {
    const bridge = new AgentchatBridge({ stateDir: tmpDir });
    const db = await bridge.initializeProject('test-project');

    await bridge.syncMember('test-project', {
      memberId: 'rm-001',
      roleName: 'coordinator',
      persona: 'Coordinator',
      agentTarget: 'coordinator',
      session: { activeSessionId: 'session-123' },
      state: 'active',
      createdAt: Date.now(),
      createdBy: { kind: 'system', name: 'test' },
    });

    const agent = getAgent(db, 'test-project', 'rm-001');
    expect(agent).not.toBeNull();
    expect(agent?.transport).toBe('control-plane-api');
  });
});
```

### 14.2. Integration Tests

```typescript
// Test: Full broadcast flow
describe('Agentchat Integration', () => {
  it('should deliver broadcast to all active members', async () => {
    // Setup: Create project with 3 roster members
    await createTestProject('int-test', [
      { memberId: 'rm-001', roleName: 'coordinator', state: 'active' },
      { memberId: 'rm-002', roleName: 'implementer', state: 'active' },
      { memberId: 'rm-003', roleName: 'reviewer', state: 'paused' },
    ]);

    // Action: Send broadcast
    const response = await fetch(`${baseUrl}/admin/projects/int-test/agentchat/broadcast`, {
      method: 'POST',
      headers: { 'x-cp-token': 'test', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Test broadcast message',
        fromMemberId: 'rm-001',
      }),
    });

    // Assert: Check delivery
    expect(response.status).toBe(201);
    const data = await response.json();
    expect(data.deliveryCount).toBe(1); // Only rm-002 (active, not sender)
    expect(data.delivery.succeeded).toBe(1);
    expect(data.delivery.skipped).toBe(1); // rm-003 is paused
  });
});
```

### 14.3. End-to-End Tests

```typescript
// Test: Human observes roster communication
describe('E2E: Human Observation', () => {
  it('should allow human to watch roster messages', async () => {
    // Setup: Start control-plane, create project with roster
    const cp = await startControlPlane();
    await createTestProject('e2e-test', [
      { memberId: 'rm-001', roleName: 'coordinator', state: 'active' },
    ]);

    // Action 1: Human registers via CLI
    const registerResult = await runCli([
      'register',
      '--channel', 'e2e-test',
      '--id', 'human-test',
      '--transport', 'stdout',
      '--target', 'stdout',
    ]);
    expect(registerResult.exitCode).toBe(0);

    // Action 2: Roster member sends broadcast
    await fetch(`${baseUrl}/admin/projects/e2e-test/agentchat/broadcast`, {
      method: 'POST',
      headers: { 'x-cp-token': 'test', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Hello from coordinator',
        fromMemberId: 'rm-001',
      }),
    });

    // Action 3: Human queries messages
    const historyResult = await runCli([
      'history',
      '--channel', 'e2e-test',
      '--last', '10',
    ]);

    // Assert: Human sees the message
    expect(historyResult.stdout).toContain('Hello from coordinator');
    expect(historyResult.stdout).toContain('rm-001');
  });
});
```

---

## 15. Open Questions

### Q1: Message Triggering Behavior

**Question:** Should incoming agentchat messages trigger a new run, or be injected as context for the next turn?

**Options:**
1. **Context injection** (recommended): Messages added to session context, visible in next turn
2. **Run trigger**: Each message creates a new run with the message as prompt
3. **Configurable**: Per-member setting for trigger vs context

**Recommendation:** Option 1 (context injection) with option to explicitly trigger via `trigger: true` parameter.

### Q2: Channel Lifecycle

**Question:** When should agentchat DBs be created and cleaned up?

**Options:**
1. **Lazy initialization**: Create on first agentchat operation
2. **Eager initialization**: Create when project is created
3. **Manual**: Explicit API call to enable agentchat for project

**Recommendation:** Option 1 (lazy initialization) with cleanup when project is deleted.

### Q3: Cross-Project Messaging

**Question:** Should roster members be able to message members in other projects?

**Decision:** No (NG3). Each project is isolated. If needed, use work items for cross-project coordination.

### Q4: Message Retention

**Question:** How long should messages be retained?

**Options:**
1. **Indefinite**: Keep all messages forever
2. **TTL-based**: Delete messages older than X days
3. **Count-based**: Keep last N messages
4. **Project lifecycle**: Delete when project is deleted

**Recommendation:** Option 4 (project lifecycle) with optional TTL-based cleanup.

### Q5: Real-time Push vs Polling

**Question:** Should roster members receive real-time push notifications for incoming messages?

**Decision:** No (polling-based). Roster members check for messages when they start a new turn or explicitly poll. This avoids complexity and maintains the existing session model.

---

## 16. Appendix

### A. File Paths

```
# Control-plane additions
packages/control-plane/src/agentchat-bridge.ts
packages/control-plane/src/admin-router/agentchat.ts
packages/control-plane/src/internal-router/agentchat.ts

# Agentchat additions
agentchat/packages/shared/src/transports/control-plane-api.ts

# Database location
~/.control-plane/agentchat/{projectId}.db

# Documentation
docs/specs/agentchat-roster-integration.md (this file)
docs/guides/agentchat-roster-integration.md
```

### B. Configuration

```typescript
// Control-plane configuration for agentchat integration
interface AgentchatBridgeConfig {
  /** Enable agentchat integration (default: true) */
  enabled: boolean;

  /** Directory for agentchat databases (default: ~/.control-plane/agentchat) */
  dbDir: string;

  /** SQLite busy timeout in ms (default: 3000) */
  busyTimeout: number;

  /** Default guard prefix for roster members (default: "# [agentchat] ") */
  guardPrefix: string;

  /** Default max inject chars for roster members (default: 2000) */
  maxInjectChars: number;

  /** Online TTL for presence calculation (default: "5m") */
  onlineTTL: string;
}
```

### C. Example Skill for Roster Member

```markdown
# agentchat:send

Send a message to other roster members in your project.

## Usage

Use this skill when you need to:
- Notify other team members about your progress
- Ask questions to specific team members
- Coordinate work on shared files

## Examples

### Broadcast to all members
```
I'll notify the team about my progress.

<agentchat:broadcast>
Completed the authentication refactor. Ready for review.
</agentchat:broadcast>
```

### Direct message to implementer
```
I need to ask the implementer about the approach.

<agentchat:dm to="implementer">
What's your plan for handling the edge case in auth.ts:42?
</agentchat:dm>
```

### Claim a file before editing
```
I'll claim the file I'm about to modify.

<agentchat:claim path="src/auth.ts" ttl="30m" note="Refactoring authentication"/>
```

### Release a claim when done
```
I'm done with the file, releasing my claim.

<agentchat:release path="src/auth.ts"/>
```
```

### D. Glossary

| Term | Definition |
|------|------------|
| **Roster** | Collection of role-based agent members in a project |
| **Roster Member** | An agent with a specific role (coordinator, implementer, etc.) |
| **Channel** | Agentchat namespace, maps 1:1 to control-plane projectId |
| **Agent** | Agentchat participant (roster member or human) |
| **Claim** | Advisory soft lock on a file or directory path |
| **Delivery** | Tracking record for message delivery to a specific recipient |
| **Transport** | Mechanism for delivering messages (ghostmux, stdout, control-plane-api) |
| **Guard Prefix** | Comment marker prepended to injected messages (e.g., "# ") |
| **Enter Policy** | When to press Enter after injecting a message |

---

*End of Specification*

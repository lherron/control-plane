# Rex vNext Protocol Specifications

This document defines the communication protocols used in Rex vNext, including message formats, data flows, and event schemas.

**Related Documentation:**
- [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) - System overview and C4 diagrams
- [ARCH-WORKITEM.md](./ARCH-WORKITEM.md) - WorkItem coordination model
- [ARCH-OPERATIONS.md](./ARCH-OPERATIONS.md) - State management and deployment

---

## Table of Contents

1. [Envelope Format](#envelope-format)
2. [Message Types](#message-types)
3. [NormalizedInput](#normalizedinput)
4. [RenderFrame](#renderframe)
5. [Session Events](#session-events)
6. [Data Flow Diagrams](#data-flow-diagrams)

---

## Envelope Format

All messages use a standardized envelope wrapper:

```typescript
interface Envelope<T extends object = object> {
  v: 1;                    // Protocol version
  id: EventId;             // Unique message ID (string alias)
  ts: number;              // Unix timestamp (ms)
  type: string;            // Message type identifier
  trace?: {                // Trace context for correlation
    gatewayId?: GatewayId;
    projectId?: ProjectId;
    runId?: RunId;
    sessionId?: string;
  };
  payload: T;              // Type-specific payload
}
```

---

## Message Types

### Gateway → Control Plane

| Type | Description | Payload |
|------|-------------|---------|
| `gateway.hello` | Gateway registration | `{ gatewayId, kind, capabilities, authToken? }` |
| `gateway.session.subscribe` | Subscribe to session events | `{ projectId, sessionId?, mode, runId? }` |
| `gateway.session.input` | User message | `NormalizedInput` (session-scoped) |
| `gateway.session.action` | Button/interaction | `{ projectId, runId?, actionId, actor? }` |
| `gateway.bindings.upsert` | Update binding | `Binding` |
| `gateway.bindings.list` | Request bindings | `{ gatewayId }` |

### Control Plane → Gateway

| Type | Description | Payload |
|------|-------------|---------|
| `cp.hello` | Registration ack | `{ cpVersion }` |
| `cp.session.subscribe.ack` | Subscription acknowledgment | `{ snapshot, streamId }` |
| `cp.session.event` | Session event stream | `{ projectId, runId?, streamId, seq, event }` |
| `cp.bindings.snapshot` | Bindings state | `{ bindings[] }` |
| `cp.sidecar.response` | Master sidecar response | `{ content, persona? }` |
| `cp.send` | Send message to channel | `{ ui, content, actions? }` |
| `cp.delete` | Delete message | `{ ui }` |
| `cp.error` | Error notification | `{ code, message }` |

---

## NormalizedInput

Platform-agnostic input from any gateway:

```typescript
interface NormalizedInput {
  gatewayId: GatewayId;              // Gateway identifier
  conversation: ConversationRef;     // Platform-specific conversation
  projectId: ProjectId;              // Target project
  ui: UiHandle;                      // UI reference for replies
  content: string;                   // User message text
  attachments?: AttachmentRef[];     // File attachments
  metadata?: Record<string, string>; // Additional metadata
  receivedAt: number;                // Receive timestamp
  inputKind?: 'message' | 'command'; // Input type
  command?: { name: string; args?: string }; // Command details
}

interface ConversationRef {
  kind: 'discord' | 'slack' | 'terminal' | 'macos';
  workspaceId?: string;              // Guild/workspace ID
  channelId?: string;                // Platform channel ID
  threadId?: string;                 // Thread ID if applicable
  userId?: string;                   // User ID
}
```

---

## RenderFrame

UI-agnostic intermediate representation for rendering:

```typescript
interface RenderFrame {
  runId: RunId;                      // Run identifier
  projectId: ProjectId;              // Project identifier
  phase: 'queued' | 'progress' | 'permission' | 'final' | 'error';
  title?: string;                    // Frame title
  blocks: RenderBlock[];             // Content blocks
  actions?: RenderAction[];          // Interactive buttons
  statusLine?: string;               // Status text
  updatedAt: number;                 // Update timestamp
  persona?: Persona;                 // Bot persona for rendering
}

interface RenderAction {
  id: string;                        // Action identifier
  kind: 'approve' | 'deny' | 'always_allow';  // Action type
  label: string;                     // Button text
  style?: 'primary' | 'danger';      // Button style
}
```

---

## Session Events

Events emitted by session backends (pi-compatible event model):

```typescript
type RexSessionEvent =
  // Run lifecycle events
  | { type: 'run_queued'; ... }
  | { type: 'run_started'; ... }
  | { type: 'run_completed'; ... }
  | { type: 'run_failed'; error: { code: string; message: string } }
  | { type: 'run_cancelled'; ... }

  // Agent events (streaming)
  | { type: 'agent_start'; ... }
  | { type: 'agent_end'; ... }
  | { type: 'turn_start'; ... }
  | { type: 'turn_end'; ... }
  | { type: 'message_start'; ... }
  | { type: 'message_update'; textDelta?: string; ... }  // Text streaming
  | { type: 'message_end'; ... }

  // Tool events
  | { type: 'tool_execution_start'; toolName: string; toolUseId: string }
  | { type: 'tool_execution_update'; ... }
  | { type: 'tool_execution_end'; ... }

  // Permission events
  | { type: 'permission_request'; ... }
  | { type: 'permission_decision'; decision: 'allow' | 'deny' | 'always_allow' }

  // Utility events
  | { type: 'notice'; ... };
```

---

## Data Flow Diagrams

### Message Flow: User Input to Response

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        MESSAGE FLOW: INPUT → RESPONSE                        │
└─────────────────────────────────────────────────────────────────────────────┘

    User                Discord              Control           Session
     │                  Gateway               Plane            Backend
     │                     │                    │                 │
     │  1. Send message    │                    │                 │
     │────────────────────▶│                    │                 │
     │                     │                    │                 │
     │                     │  2. gateway.       │                 │
     │                     │   session.input    │                 │
     │                     │───────────────────▶│                 │
     │                     │                    │                 │
     │                     │                    │  3. Check queue │
     │                     │                    │─────────┐       │
     │                     │                    │         │       │
     │                     │                    │◀────────┘       │
     │                     │                    │                 │
     │                     │  4. cp.session.    │                 │
     │                     │   event (run_queued)                 │
     │                     │◀───────────────────│                 │
     │                     │                    │                 │
     │  5. "Queued"        │                    │                 │
     │◀────────────────────│                    │                 │
     │                     │                    │                 │
     │                     │                    │  6. inject()    │
     │                     │                    │────────────────▶│
     │                     │                    │                 │
     │                     │                    │  7. Events      │
     │                     │                    │◀────────────────│
     │                     │                    │   (streaming)   │
     │                     │                    │                 │
     │                     │  8. cp.session.    │                 │
     │                     │   event (streaming)│                 │
     │                     │◀───────────────────│                 │
     │                     │                    │                 │
     │  9. Progress update │                    │                 │
     │◀────────────────────│                    │                 │
     │                     │                    │                 │
     │                     │                    │  10. Complete   │
     │                     │                    │◀────────────────│
     │                     │                    │                 │
     │                     │  11. cp.session.   │                 │
     │                     │   event (run_      │                 │
     │                     │   completed)       │                 │
     │                     │◀───────────────────│                 │
     │                     │                    │                 │
     │  12. Final response │                    │                 │
     │◀────────────────────│                    │                 │
     │                     │                    │                 │
```

Note: Gateways construct RenderFrames locally from the session event stream rather than receiving pre-built frames from CP.

### Permission Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            PERMISSION FLOW                                   │
└─────────────────────────────────────────────────────────────────────────────┘

   Claude Code           rex-hook            Control           Discord          User
       │                    │                 Plane            Gateway           │
       │                    │                   │                 │              │
       │  1. Tool call      │                   │                 │              │
       │   (hook trigger)   │                   │                 │              │
       │───────────────────▶│                   │                 │              │
       │                    │                   │                 │              │
       │                    │  2. POST          │                 │              │
       │                    │  /hooks/permission│                 │              │
       │                    │  (long-poll)      │                 │              │
       │                    │──────────────────▶│                 │              │
       │                    │                   │                 │              │
       │                    │                   │  3. cp.session. │              │
       │                    │                   │  event (perm_   │              │
       │                    │                   │  request)       │              │
       │                    │                   │────────────────▶│              │
       │                    │                   │                 │              │
       │                    │                   │                 │  4. Show     │
       │                    │                   │                 │   buttons    │
       │                    │                   │                 │─────────────▶│
       │                    │                   │                 │              │
       │                    │                   │                 │  5. Click    │
       │                    │                   │                 │   Approve    │
       │                    │                   │                 │◀─────────────│
       │                    │                   │                 │              │
       │                    │                   │  6. gateway.    │              │
       │                    │                   │  session.action │              │
       │                    │                   │◀────────────────│              │
       │                    │                   │                 │              │
       │                    │  7. HTTP response │                 │              │
       │                    │  { allow: true }  │                 │              │
       │                    │◀──────────────────│                 │              │
       │                    │                   │                 │              │
       │  8. Decision JSON  │                   │                 │              │
       │     to stdout      │                   │                 │              │
       │◀───────────────────│                   │                 │              │
       │                    │                   │                 │              │
       │  9. Continue       │                   │                 │              │
       │     execution      │                   │                 │              │
       │                    │                   │                 │              │
```

### Master/Blaster Triage Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         MASTER/BLASTER TRIAGE                                │
└─────────────────────────────────────────────────────────────────────────────┘

   User                 Discord             Control            Session
    │                   Gateway              Plane             Backend
    │                      │                   │                  │
    │  "What time is it?"  │                   │                  │
    │─────────────────────▶│                   │                  │
    │                      │                   │                  │
    │                      │  gateway.session  │                  │
    │                      │  .input           │                  │
    │                      │──────────────────▶│                  │
    │                      │                   │                  │
    │                      │                   │  Sidecar triage  │
    │                      │                   │─────────┐        │
    │                      │                   │ SIDECAR │        │
    │                      │                   │◀────────┘        │
    │                      │                   │                  │
    │                      │  cp.sidecar.      │                  │
    │                      │  response         │                  │
    │                      │◀──────────────────│                  │
    │                      │                   │                  │
    │  Quick response      │                   │                  │
    │  via MASTER bot      │                   │                  │
    │◀─────────────────────│                   │                  │
    │                      │                   │                  │
    │                      │                   │                  │
    │  "Debug this error"  │                   │                  │
    │─────────────────────▶│                   │                  │
    │                      │                   │                  │
    │                      │  gateway.session  │                  │
    │                      │  .input           │                  │
    │                      │──────────────────▶│                  │
    │                      │                   │                  │
    │                      │                   │  Sidecar triage  │
    │                      │                   │─────────┐        │
    │                      │                   │  AGENT  │        │
    │                      │                   │◀────────┘        │
    │                      │                   │                  │
    │                      │                   │  inject()        │
    │                      │                   │─────────────────▶│
    │                      │                   │                  │
    │                      │                   │  Events stream   │
    │                      │                   │◀─────────────────│
    │                      │                   │                  │
    │                      │  cp.session.event │                  │
    │                      │  (via BLASTER)    │                  │
    │                      │◀──────────────────│                  │
    │                      │                   │                  │
    │  Full response       │                   │                  │
    │  via BLASTER bot     │                   │                  │
    │◀─────────────────────│                   │                  │
    │                      │                   │                  │
```

---

*See [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) for system overview and component diagrams.*

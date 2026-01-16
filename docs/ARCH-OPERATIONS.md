# Rex vNext Operations Reference

This document covers state management, deployment architecture, and type reference for Rex vNext.

**Related Documentation:**
- [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) - System overview and C4 diagrams
- [ARCH-PROTOCOLS.md](./ARCH-PROTOCOLS.md) - Protocol specifications
- [ARCH-WORKITEM.md](./ARCH-WORKITEM.md) - WorkItem coordination model

---

## Table of Contents

1. [State Management](#state-management)
2. [Run State Machine](#run-state-machine)
3. [Session Lifecycle](#session-lifecycle)
4. [Deployment Architecture](#deployment-architecture)
5. [Environment Configuration](#environment-configuration)
6. [Type Reference](#type-reference)
7. [C4 Diagram Metadata](#c4-diagram-metadata)

---

## State Management

### State Persistence Structure

```
~/.control-plane/
├── state/
│   ├── projects.json          # Project configurations
│   ├── bindings.json          # Gateway-to-project bindings
│   ├── sessions/
│   │   └── index.json         # Session metadata index
│   ├── runs/
│   │   ├── index.json         # Run history index (optional)
│   │   └── <runId>.json        # Run detail snapshots
│   ├── recordings/
│   │   ├── index.json         # Recording summaries
│   │   └── <id>/events.jsonl  # Recording event stream
│   └── media/
│       ├── <id>.bin           # Stored media blobs
│       └── <id>.json          # Media metadata
├── logs/
│   ├── cp.log                 # Control plane logs
│   └── gateway.log            # Gateway logs
└── projects-wrkq.db           # WRKQ SQLite database
```

Note: Session backend outputs (pi JSONL sessions, transcripts) live outside CP state
directories (e.g., under `~/.pi/agent/...`) and are referenced by path when needed.

---

## Run State Machine

```
                              ┌──────────────┐
                              │   QUEUED     │
                              │              │
                              └───────┬──────┘
                                      │ dequeue
                                      ▼
                              ┌──────────────┐
                              │  INJECTING   │
                              │              │
                              └───────┬──────┘
                                      │ inject complete
                                      ▼
                    ┌─────────────────────────────────────┐
                    │                                     │
             ┌──────┴──────┐                       ┌──────┴──────┐
             │   RUNNING   │◀─────────────────────│  AWAITING   │
             │             │   permission         │ PERMISSION  │
             │             │   resolved           │             │
             └──────┬──────┘                       └─────────────┘
                    │                                     ▲
                    │ permission                          │
                    │ requested                           │
                    └─────────────────────────────────────┘
                    │
        ┌───────────┼───────────┐
        │           │           │
        ▼           ▼           ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│  COMPLETED   │ │   FAILED     │ │  CANCELLED   │
│              │ │              │ │              │
└──────────────┘ └──────────────┘ └──────────────┘

Terminal-launched runs:
  LAUNCHED ──(first hook)──> RUNNING
```

---

## Session Lifecycle

```typescript
// Session record structure (Control Plane canonical)
type SessionRecordStatus = 'active' | 'archived';
type SessionBackendKind = 'agent-sdk' | 'pi' | 'playback' | 'mock';

interface SessionRecord {
  sessionId: string;               // CP session UUID
  projectId: string;               // Associated project
  status: SessionRecordStatus;     // Active or archived
  backendKind: SessionBackendKind; // Backend type
  backend?: {                      // Backend-specific refs
    sessionId?: string;
    sessionPath?: string;
    config?: Record<string, unknown>;
  };
  gatewayMeta?: {                  // Gateway metadata (e.g., Discord)
    discord?: { channelId?: string; threadId?: string };
  };
  name?: string;
  description?: string;
  createdAt: number;
  lastActivityAt: number;
}
```

---

## Deployment Architecture

### Development Stack

```
┌─────────────────────────────────────────────────────────────────┐
│                     DEVELOPMENT STACK                            │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────┐     ┌─────────────────────┐
│   Control Plane     │     │   Discord Gateway   │
│   Port: 18420       │◀────│                     │
│                     │     │   MASTER_TOKEN      │
│   CP_TOKEN=dev      │     │   BLASTER_TOKEN     │
└─────────────────────┘     └─────────────────────┘
          │
          │
          ▼
┌─────────────────────┐
│   Local Filesystem  │
│                     │
│ ~/.control-plane/   │
│   ├── state/        │
│   ├── logs/         │
│   └── projects-     │
│       wrkq.db       │
└─────────────────────┘
```

### Process Management

```bash
# Start all services
just up

# Individual services
just start-cp          # Control Plane only
just start-discord     # Discord Gateway only

# Development mode (watch + restart)
bun run dev

# Production mode
NODE_ENV=production bun run start:cp
```

---

## Environment Configuration

| Variable | Dev Value | Prod Value | Description |
|----------|-----------|------------|-------------|
| `CP_PORT` | 18420 | 8420 | Control plane port |
| `CP_TOKEN` | dev | (secure) | Authentication token |
| `CP_STATE_DIR` | ~/.control-plane/state | /var/lib/cp/state | State directory |
| `LOG_LEVEL` | debug | info | Logging verbosity |

---

## Type Reference

### Core Types (from `packages/shared/src/types.ts`)

```typescript
// Envelope wrapper for all messages
export interface Envelope<T = unknown> {
  v: 1;
  id: string;
  ts: number;
  type: string;
  trace?: string;
  payload: T;
}

// Platform-agnostic user input
export interface NormalizedInput {
  gatewayId: GatewayId;
  conversation: ConversationRef;
  projectId: ProjectId;
  ui: UiHandle;
  content: string;
  attachments?: AttachmentRef[];
  metadata?: Record<string, string>;
  receivedAt: number;
  inputKind?: 'message' | 'command';
  command?: { name: string; args?: string };
}

// UI-agnostic render output
export interface RenderFrame {
  runId: RunId;
  projectId: ProjectId;
  phase: 'queued' | 'progress' | 'permission' | 'final' | 'error';
  title?: string;
  blocks: RenderBlock[];
  actions?: RenderAction[];
  statusLine?: string;
  updatedAt: number;
  persona?: Persona;
}

// Run tracking (extended for WorkItem support)
export interface Run {
  id: string;
  sessionId: string;
  state: RunState;
  input: NormalizedInput;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  // WorkItem extensions (optional - present when run is part of WorkItem)
  workItemId?: string;          // FK to WorkItem coordination hub
  kind?: RunKind;               // Type of work (triage, implement, review, etc.)
  roleName?: RoleName;          // Role performing the work
  parentRunId?: string;         // For hierarchical runs (coordinator → worker)
  workspaceId?: string;         // Which workspace/worktree for code changes
  lastHeartbeatAt?: number;     // For stalled run detection
}

// Session record
export interface SessionRecord {
  id: string;
  projectId: string;
  backendType: BackendType;
  state: SessionState;
  activeRunId?: string;
  createdAt: number;
  lastActivityAt: number;
}
```

### Protocol Schemas (from `packages/shared/src/schemas/`)

Schemas are located in `packages/shared/src/schemas/ws.ts` and `packages/shared/src/schemas/session-events.ts`:

```typescript
// Gateway hello (ws.ts)
export const GatewayHelloSchema = z.object({
  gatewayId: z.string(),
  kind: z.enum(['discord', 'terminal', 'cli', 'test']).optional(),
  capabilities: GatewayCapabilitiesSchema.optional(),
  authToken: z.string().optional(),
});

// Gateway session input (session-events.ts)
export const GatewaySessionInputSchema = z.object({
  input: z.object({
    gatewayId: z.string(),
    conversation: ConversationRefSchema,
    projectId: z.string(),
    ui: UiHandleSchema,
    content: z.string(),
    // ... additional fields
  }),
});

// Gateway session action (session-events.ts)
export const GatewaySessionActionSchema = z.object({
  projectId: z.string(),
  runId: z.string().optional(),
  actionId: z.string(),
  source: z.enum(['sidecar', 'run']).optional(),
  actor: z.object({ userId: z.string() }).optional(),
});

// Note: cp.render is deprecated; rendering uses cp.session.event
// with session events that gateways use to construct RenderFrames
```

---

## C4 Diagram Metadata

For generating C4 diagrams from this documentation:

### PlantUML Workspace Definition

```plantuml
@startuml
!include https://raw.githubusercontent.com/plantuml-stdlib/C4-PlantUML/master/C4_Container.puml

title Rex vNext - Container Diagram

Person(user, "User", "End user interacting via chat or terminal")

System_Boundary(rex, "Rex vNext") {
  Container(discord_gw, "Discord Gateway", "TypeScript/Node.js", "Translates Discord events, renders responses")
  Container(terminal_gw, "Terminal Gateway", "TypeScript/Node.js", "Terminal interface via Ghostty")
  Container(cp, "Control Plane", "TypeScript/Express.js", "Central orchestrator")
  Container(agent_sdk, "Agent SDK Session", "TypeScript", "Anthropic agent-sdk wrapper")
  Container(pi_session, "Pi Session", "TypeScript", "Claude Code pi wrapper")
  Container(hooks_bin, "rex-hook", "TypeScript/Binary", "Claude Code hooks integration")
}

System_Ext(discord, "Discord", "Chat platform")
System_Ext(anthropic, "Anthropic API", "Claude AI models")
System_Ext(wrkq, "WRKQ", "Task management")
System_Ext(filesystem, "File System", "Local storage")

Rel(user, discord, "Uses")
Rel(discord, discord_gw, "WebSocket")
Rel(user, terminal_gw, "Terminal")
Rel(discord_gw, cp, "WebSocket", "Envelope protocol")
Rel(terminal_gw, cp, "WebSocket", "Envelope protocol")
Rel(cp, agent_sdk, "Internal", "SessionBackend interface")
Rel(cp, pi_session, "Internal", "SessionBackend interface")
Rel(hooks_bin, cp, "HTTP", "/hooks/* endpoints")
Rel(agent_sdk, anthropic, "HTTPS", "API calls")
Rel(cp, wrkq, "SQLite", "Task management")
Rel(cp, filesystem, "File I/O", "State persistence")

@enduml
```

### Structurizr DSL

```dsl
workspace "Rex vNext" "AI-powered coding assistant platform" {

    model {
        user = person "User" "End user"

        rexSystem = softwareSystem "Rex vNext" "AI coding assistant" {
            discordGateway = container "Discord Gateway" "TypeScript/Node.js" "Discord adapter"
            terminalGateway = container "Terminal Gateway" "TypeScript/Node.js" "Terminal adapter"
            controlPlane = container "Control Plane" "TypeScript/Express.js" "Central orchestrator"
            agentSdkSession = container "Agent SDK Session" "TypeScript" "Anthropic SDK wrapper"
            piSession = container "Pi Session" "TypeScript" "Pi wrapper"
            rexHook = container "rex-hook" "TypeScript" "Hook binary"
        }

        discord = softwareSystem "Discord" "Chat platform" "External"
        anthropic = softwareSystem "Anthropic API" "AI models" "External"
        wrkq = softwareSystem "WRKQ" "Task management" "External"

        user -> discord "Uses"
        discord -> discordGateway "Events"
        user -> terminalGateway "Commands"
        discordGateway -> controlPlane "WebSocket"
        terminalGateway -> controlPlane "WebSocket"
        controlPlane -> agentSdkSession "Manages"
        controlPlane -> piSession "Manages"
        rexHook -> controlPlane "HTTP"
        agentSdkSession -> anthropic "API calls"
        controlPlane -> wrkq "Tasks"
    }

    views {
        systemContext rexSystem "SystemContext" {
            include *
            autoLayout
        }

        container rexSystem "Containers" {
            include *
            autoLayout
        }
    }
}
```

---

*See [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) for system overview and component diagrams.*

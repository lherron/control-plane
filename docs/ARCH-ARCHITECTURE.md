# Rex vNext Architecture Documentation

This document provides comprehensive architectural documentation for Rex vNext, a system that bridges interactive frontends (Discord, Terminal) to AI-powered session backends. It includes sufficient detail to recreate C4 diagrams and understand the system's design.

**Related Documentation:**
- [ARCH-PROTOCOLS.md](./ARCH-PROTOCOLS.md) - Protocol specifications and data flows
- [ARCH-WORKITEM.md](./ARCH-WORKITEM.md) - WorkItem coordination model for multi-agent collaboration
- [ARCH-OPERATIONS.md](./ARCH-OPERATIONS.md) - State management, deployment, and type reference

---

## Table of Contents

1. [System Overview](#system-overview)
2. [C4 Model](#c4-model)
   - [Level 1: System Context](#level-1-system-context)
   - [Level 2: Container Diagram](#level-2-container-diagram)
   - [Level 3: Component Diagrams](#level-3-component-diagrams)
3. [Package Architecture](#package-architecture)
4. [Key Architectural Patterns](#key-architectural-patterns)

---

## System Overview

Rex vNext is a multi-tier architecture that enables AI-powered coding assistants to interact with users across multiple platforms. The system separates concerns into:

- **Gateway Adapters**: Platform-specific UIs (Discord, Terminal) that translate inbound events into a normalized model
- **Control Plane**: Frontend-agnostic orchestration handling routing, state, session lifecycle, and permissions
- **Session Backends**: Pluggable AI engines (agent-sdk, pi) that execute user requests
- **Sidecar (Master/Blaster)**: Preprocessing router that triages messages for efficiency

### Design Principles

1. **Frontend Agnostic**: The Control Plane knows nothing about Discord, Slack, or Terminal specifics
2. **Protocol-Driven**: All communication uses well-defined Zod-validated schemas
3. **Event Sourced**: Session state is derived from an ordered stream of events
4. **Pluggable Backends**: Session backends implement a common interface
5. **UI-Agnostic Rendering**: `RenderFrame` intermediate representation allows any gateway to render appropriately

---

## C4 Model

### Level 1: System Context

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              SYSTEM CONTEXT                                  │
└─────────────────────────────────────────────────────────────────────────────┘

                    ┌─────────────┐
                    │    User     │
                    │  (Person)   │
                    └──────┬──────┘
                           │
           ┌───────────────┼───────────────┐
           │               │               │
           ▼               ▼               ▼
    ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
    │   Discord   │ │   Slack     │ │  Terminal   │
    │  (External) │ │  (Future)   │ │  (External) │
    └──────┬──────┘ └──────┬──────┘ └──────┬──────┘
           │               │               │
           └───────────────┼───────────────┘
                           │
                           ▼
              ┌────────────────────────┐
              │                        │
              │     REX vNEXT          │
              │   (Software System)    │
              │                        │
              │  AI-powered coding     │
              │  assistant platform    │
              │                        │
              └────────────────────────┘
                           │
           ┌───────────────┼───────────────┐
           │               │               │
           ▼               ▼               ▼
    ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
    │  Anthropic  │ │    WRKQ     │ │    File     │
    │     API     │ │   (Tasks)   │ │   System    │
    │  (External) │ │  (External) │ │  (External) │
    └─────────────┘ └─────────────┘ └─────────────┘
```

#### Actors and External Systems

| Element | Type | Description |
|---------|------|-------------|
| User | Person | End user interacting via Discord, Terminal, or other platforms |
| Discord | External System | Chat platform with dual-bot architecture (Master/Blaster) |
| Slack | External System | Future chat platform integration |
| Terminal | External System | CLI/Ghostty terminal interface |
| Anthropic API | External System | Claude AI model provider |
| WRKQ | External System | Task management system with SQLite storage |
| File System | External System | Local filesystem for workspaces, state, logs |

---

### Level 2: Container Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            CONTAINER DIAGRAM                                 │
└─────────────────────────────────────────────────────────────────────────────┘

                              ┌─────────────────────────────────────┐
                              │           GATEWAY LAYER             │
                              ├─────────────────────────────────────┤
     ┌────────────────────────┤                                     ├────────────────────────┐
     │                        │                                     │                        │
     ▼                        ▼                                     ▼                        │
┌─────────────┐        ┌─────────────┐                       ┌─────────────┐                 │
│  Discord    │        │  Terminal   │                       │   Future    │                 │
│  Gateway    │        │  Gateway    │                       │  Gateways   │                 │
│             │        │             │                       │             │                 │
│ TypeScript  │        │ TypeScript  │                       │             │                 │
│ Node.js     │        │ Node.js     │                       │             │                 │
└──────┬──────┘        └──────┬──────┘                       └─────────────┘                 │
       │                      │                                                              │
       │ WebSocket            │ WebSocket                                                    │
       │                      │                                                              │
       └──────────────────────┼──────────────────────────────────────────────────────────────┘
                              │
                              ▼
              ┌───────────────────────────────┐
              │                               │
              │       CONTROL PLANE           │
              │                               │
              │  ┌─────────────────────────┐  │
              │  │   Gateway Server (WS)   │  │
              │  └───────────┬─────────────┘  │
              │              │                │
              │  ┌───────────▼─────────────┐  │
              │  │     Run Manager         │  │
              │  │  (Queue + Lifecycle)    │  │
              │  └───────────┬─────────────┘  │
              │              │                │
              │  ┌───────────▼─────────────┐  │
              │  │   Permission Manager    │  │
              │  └───────────┬─────────────┘  │
              │              │                │
              │  ┌───────────▼─────────────┐  │
              │  │      Event Hub          │  │
              │  │   (Pub/Sub Fanout)      │  │
              │  └───────────┬─────────────┘  │
              │              │                │
              │  TypeScript / Express.js     │
              │  Port: 18420 (dev) / 8420    │
              └───────────────┬───────────────┘
                              │
           ┌──────────────────┼──────────────────┐
           │                  │                  │
           ▼                  ▼                  ▼
    ┌─────────────┐    ┌─────────────┐    ┌─────────────┐
    │  Agent SDK  │    │     Pi      │    │    Mock/    │
    │   Session   │    │   Session   │    │  Playback   │
    │   Backend   │    │   Backend   │    │   Backend   │
    └─────────────┘    └─────────────┘    └─────────────┘

              ┌───────────────────────────────┐
              │         HOOKS LAYER           │
              ├───────────────────────────────┤
              │                               │
              │  ┌─────────────────────────┐  │
              │  │      rex-hook           │  │
              │  │   (Claude Code Hook)    │  │
              │  └───────────┬─────────────┘  │
              │              │ HTTP           │
              │              ▼                │
              │       Control Plane           │
              │       /hooks/* endpoints      │
              │                               │
              └───────────────────────────────┘
```

#### Container Descriptions

| Container | Technology | Purpose |
|-----------|------------|---------|
| Discord Gateway | TypeScript/Node.js | Translates Discord events to NormalizedInput, renders RenderFrames to Discord messages |
| Terminal Gateway | TypeScript/Node.js | Interfaces with Ghostty terminal via Unix domain sockets |
| Control Plane | TypeScript/Express.js | Central orchestrator: routing, run lifecycle, permissions, event fanout |
| Agent SDK Session | TypeScript | Wraps Anthropic's agent-sdk for AI interactions |
| Pi Session | TypeScript | Wraps pi CLI for Claude Code interactions |
| Mock/Playback | TypeScript | Testing backends for deterministic replays |
| rex-hook | TypeScript/Binary | Claude Code hooks integration via stdin/stdout |

---

### Level 3: Component Diagrams

#### Control Plane Components

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        CONTROL PLANE COMPONENTS                              │
└─────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│                              CONTROL PLANE                                   │
│                                                                              │
│  ┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐     │
│  │   HTTP Server    │     │  Gateway Server  │     │  Admin Router    │     │
│  │   (Express.js)   │◄────┤   (WebSocket)    │     │  (/admin/*)      │     │
│  │                  │     │                  │     │                  │     │
│  │  /hooks/*        │     │  /ws endpoint    │     │  /admin/wrkq/*   │     │
│  │  /health         │     │  Envelope I/O    │     │  /admin/spaces/* │     │
│  └────────┬─────────┘     └────────┬─────────┘     └────────┬─────────┘     │
│           │                        │                        │               │
│           └────────────────────────┼────────────────────────┘               │
│                                    │                                        │
│                                    ▼                                        │
│           ┌──────────────────────────────────────────────────┐              │
│           │                   EVENT HUB                       │              │
│           │                                                   │              │
│           │  - Topic-based pub/sub                           │              │
│           │  - Gateway subscriptions                         │              │
│           │  - Event fanout to all interested parties        │              │
│           │                                                   │              │
│           └───────────────────────┬───────────────────────────┘              │
│                                   │                                         │
│           ┌───────────────────────┼───────────────────────────┐              │
│           │                       │                           │              │
│           ▼                       ▼                           ▼              │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐         │
│  │   RUN MANAGER    │   │    PERMISSION    │   │     PROJECT      │         │
│  │                  │   │     MANAGER      │   │    REGISTRY      │         │
│  │  - Run lifecycle │   │                  │   │                  │         │
│  │  - Queue mgmt    │   │  - Tool approval │   │  - Projects      │         │
│  │  - State machine │   │  - Policy eval   │   │  - Bindings      │         │
│  │  - Concurrency   │   │  - Auto-allow    │   │  - Spaces        │         │
│  └────────┬─────────┘   └────────┬─────────┘   └────────┬─────────┘         │
│           │                      │                      │                   │
│           └──────────────────────┼──────────────────────┘                   │
│                                  │                                          │
│           ┌──────────────────────┼──────────────────────┐                    │
│           │                      │                      │                    │
│           ▼                      ▼                      ▼                    │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐         │
│  │   WORKITEM       │   │   SESSION        │   │     LOCK         │         │
│  │   COORDINATOR    │   │   REPOSITORY     │   │    MANAGER       │         │
│  │                  │   │                  │   │                  │         │
│  │  - Multi-run     │   │  - Session mgmt  │   │  - Acquire/renew │         │
│  │  - Role enforce  │   │  - State persist │   │  - Release/TTL   │         │
│  │  - Blackboard    │   │  - Backend factory│   │  - Conflicts     │         │
│  │  - Event stream  │   │                  │   │                  │         │
│  └────────┬─────────┘   └────────┬─────────┘   └────────┬─────────┘         │
│           │                      │                      │                   │
│           └──────────────────────┼──────────────────────┘                   │
│                                  │                                          │
│           ┌───────────────────────┼───────────────────────────┐              │
│           │                       │                           │              │
│           ▼                       ▼                           ▼              │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐         │
│  │   SIDECAR        │   │     GHOSTTY      │   │     WRKQ         │         │
│  │   SERVICE        │   │     CLIENT       │   │   INTEGRATION    │         │
│  │                  │   │                  │   │                  │         │
│  │  - Triage logic  │   │  - UDS client    │   │  - Task queries  │         │
│  │  - Master LLM    │   │  - Terminal ctrl │   │  - State updates │         │
│  │  - Route to      │   │  - Window mgmt   │   │  - Project sync  │         │
│  │    Blaster       │   │                  │   │                  │         │
│  └──────────────────┘   └──────────────────┘   └──────────────────┘         │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

#### Discord Gateway Components

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                      DISCORD GATEWAY COMPONENTS                              │
└─────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│                            DISCORD GATEWAY                                   │
│                                                                              │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                         BOT CLIENTS                                   │   │
│  │                                                                       │   │
│  │   ┌─────────────────────┐         ┌─────────────────────┐            │   │
│  │   │    MASTER BOT       │         │    BLASTER BOT      │            │   │
│  │   │                     │         │                     │            │   │
│  │   │  - Receives msgs    │         │  - Renders output   │            │   │
│  │   │  - Sidecar triage   │         │  - Agent responses  │            │   │
│  │   │  - Quick responses  │         │  - Code blocks      │            │   │
│  │   │  - Commands         │         │  - Permissions UI   │            │   │
│  │   │                     │         │                     │            │   │
│  │   └─────────────────────┘         └─────────────────────┘            │   │
│  │                                                                       │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
│  ┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐       │
│  │  INPUT HANDLER   │    │  SESSION EVENTS  │    │    RENDERER      │       │
│  │                  │    │    MANAGER       │    │                  │       │
│  │  - Message parse │    │                  │    │  - RenderFrame   │       │
│  │  - Normalize     │───▶│  - Event reduce  │───▶│    to Discord    │       │
│  │  - Attachment    │    │  - State derive  │    │  - Embeds        │       │
│  │    handling      │    │  - Frame emit    │    │  - Components    │       │
│  │                  │    │                  │    │  - Code blocks   │       │
│  └──────────────────┘    └──────────────────┘    └──────────────────┘       │
│                                                                              │
│  ┌──────────────────┐    ┌──────────────────┐                               │
│  │  ACTION HANDLER  │    │   WS CLIENT      │                               │
│  │                  │    │  (gateway-core)  │                               │
│  │  - Button clicks │    │                  │                               │
│  │  - Approval/Deny │◄───┤  - CP connection │                               │
│  │  - Menu select   │    │  - Envelope I/O  │                               │
│  │                  │    │  - Reconnection  │                               │
│  └──────────────────┘    └──────────────────┘                               │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

#### Session Backend Components

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                      SESSION BACKEND COMPONENTS                              │
└─────────────────────────────────────────────────────────────────────────────┘

                         SessionBackend Interface
                     ┌─────────────────────────────────────────┐
                     │  interface SessionBackend {             │
                     │    ensureStarted(project, session?);    │
                     │    restart(projectId, reason?, sessionId?); │
                     │    status(projectId, sessionId?);       │
                     │    sendUserPrompt(projectId, text, opts?);  │
                     │  }                                      │
                     └─────────────────────────────────────────┘
                                    │
            ┌───────────────────────┼───────────────────────┐
            │                       │                       │
            ▼                       ▼                       ▼
   ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
   │   AGENT SDK     │    │       PI        │    │   MOCK/REPLAY   │
   │    SESSION      │    │    SESSION      │    │    SESSION      │
   │                 │    │                 │    │                 │
   │  ┌───────────┐  │    │  ┌───────────┐  │    │  ┌───────────┐  │
   │  │  Wrapper  │  │    │  │ In-Process│  │    │  │  JSONL    │  │
   │  │  around   │  │    │  │  Session  │  │    │  │  Reader   │  │
   │  │ @anthropic│  │    │  │           │  │    │  │           │  │
   │  │ /agent-sdk│  │    │  │  Uses     │  │    │  │  Replays  │  │
   │  └───────────┘  │    │  │ pi-coding │  │    │  │  recorded │  │
   │                 │    │  │  -agent   │  │    │  │  events   │  │
   │  Direct API     │    │  └───────────┘  │    │  └───────────┘  │
   │  calls to       │    │                 │    │                 │
   │  Anthropic      │    │  Event stream   │    │  Deterministic  │
   │                 │    │  via callbacks  │    │  testing        │
   │  Event stream   │    │  (in-process)   │    │                 │
   │  via callbacks  │    │                 │    │                 │
   │                 │    │                 │    │                 │
   └─────────────────┘    └─────────────────┘    └─────────────────┘
```

---

## Package Architecture

### Monorepo Structure

```
control-plane/
├── packages/
│   ├── shared/              # @lherron/shared - Core types + Zod schemas
│   ├── control-plane/       # @lherron/control-plane - Main server
│   ├── gateway-core/        # @lherron/gateway-core - WS client lib
│   ├── gateway-discord/     # @lherron/gateway-discord - Discord adapter
│   ├── gateway-terminal/    # @lherron/gateway-terminal - Terminal adapter
│   ├── hooks/               # @lherron/hooks - Hook definitions
│   ├── hooks-runtime/       # @lherron/hooks-runtime - Hook utilities
│   ├── hooks-bin/           # @lherron/hooks-bin - rex-hook binary
│   ├── session-agent-sdk/   # @lherron/session-agent-sdk - Agent SDK backend
│   ├── session-pi/          # @lherron/session-pi - Pi backend
│   ├── sidecar/             # @lherron/sidecar - Master/Blaster triage
│   ├── cli/                 # @lherron/cli - CLI tools
│   ├── admin-ui/            # @rex/admin-ui - Admin web interface
│   └── text-viewer/         # @lherron/text-viewer - Terminal text viewer
├── tests/
│   ├── integration/         # Integration tests
│   └── fixtures/            # Test fixtures (transcripts)
└── scripts/                 # Utility scripts
```

### Dependency Graph

```
                              ┌─────────────┐
                              │   shared    │
                              │(types+schemas)│
                              └──────┬──────┘
                                     │
           ┌─────────────────────────┼─────────────────────────┐
           │                         │                         │
           ▼                         ▼                         ▼
    ┌─────────────┐          ┌─────────────┐          ┌─────────────┐
    │gateway-core │          │   sidecar   │          │hooks-runtime│
    └──────┬──────┘          └──────┬──────┘          └──────┬──────┘
           │                        │                        │
           │                        │                        │
           ▼                        ▼                        ▼
    ┌─────────────┐          ┌─────────────┐          ┌─────────────┐
    │  gateway-   │          │  control-   │          │  hooks-bin  │
    │  discord    │          │   plane     │◄─────────┤  (rex-hook) │
    └─────────────┘          └──────┬──────┘          └─────────────┘
                                    │
                    ┌───────────────┼───────────────┐
                    │               │               │
                    ▼               ▼               ▼
             ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
             │session-agent│ │ session-pi  │ │    cli      │
             │    -sdk     │ │             │ │             │
             └─────────────┘ └─────────────┘ └─────────────┘
```

### Package Responsibilities

| Package | Responsibility | Key Exports |
|---------|---------------|-------------|
| `shared` | Core types + Zod schemas | `Envelope`, `NormalizedInput`, `RenderFrame`, `Run`, `SessionEvent`, all Zod schemas |
| `control-plane` | Central orchestration | Express server, services |
| `gateway-core` | Gateway utilities | `GatewayWsClient`, envelope helpers |
| `gateway-discord` | Discord integration | Discord.js bot, renderer |
| `gateway-terminal` | Terminal integration | Ghostty/terminal interface |
| `hooks-runtime` | Hook utilities | HTTP client, stdin parsing |
| `hooks-bin` | Claude Code hook | `rex-hook` binary entry |
| `session-agent-sdk` | Agent SDK wrapper | `AgentSDKBackend`, `AgentSDKSessionBackend` |
| `session-pi` | Pi in-process wrapper | `PiSessionBackend` |
| `sidecar` | Message triage | `HybridTriageService`, `BasicSidecarResponder` |
| `cli` | Administrative CLI | Space/binding management |
| `admin-ui` | Admin web interface | React UI for control plane |
| `text-viewer` | Terminal text viewer | Text rendering utilities |

Note: The `hooks` package directory exists but is currently empty (placeholder).

---

## Key Architectural Patterns

### 1. Event-Driven Architecture

The system uses an event hub for space-scoped event fanout:

```typescript
// Gateway subscribes to a project's events
eventHub.subscribe(gatewayId, {
  projectId: 'my-project',
  mode: 'watch',  // or 'attach' for run-specific filtering
  streamId: 'main',
  wantSnapshot: true
});

// Session backend emits events
eventHub.emit(projectId, event, runId, sessionId);
```

The EventHub maintains sequence counters, caches events for replay, and supports dual-stream emission (main stream + session-specific streams).

### 2. Factory Pattern for Backends

Session backends are created via a factory:

```typescript
interface SessionBackendFactory {
  create(config: SessionConfig): SessionBackend;
  supports(backendType: string): boolean;
}

// Registration
registry.registerFactory('agent-sdk', agentSdkFactory);
registry.registerFactory('pi', piFactory);

// Creation
const backend = registry.create(projectConfig.backend, config);
```

### 3. Strategy Pattern for Triage

The sidecar uses a triage service interface:

```typescript
interface SidecarTriageService {
  triage(input: NormalizedInput, context: SidecarTriageContext): Promise<TriageResult>;
}

interface TriageResult {
  handler: 'sidecar' | 'agent';  // sidecar = Master handles, agent = Blaster handles
  reason?: string;
  confidence?: number;
}

// Implementation
class HybridTriageService implements SidecarTriageService {
  // Combines pattern matching with optional LLM classification
}
```

### 4. Middleware Pipeline

HTTP and WebSocket handlers use middleware:

```typescript
// Authentication middleware
app.use('/admin/*', authenticateToken);

// Request logging
app.use(requestLogger);

// Error handling
app.use(errorHandler);
```

### 5. Repository Pattern

Data access is abstracted through repositories:

```typescript
interface SessionRepository {
  get(id: string): Promise<SessionRecord | null>;
  save(record: SessionRecord): Promise<void>;
  list(filter: SessionFilter): Promise<SessionRecord[]>;
  delete(id: string): Promise<void>;
}
```

---

*Document generated from codebase analysis. Last updated: 2025*

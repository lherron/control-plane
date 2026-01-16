# Rex vNext Architecture Documentation

This document provides comprehensive architectural documentation for Rex vNext, a system that bridges interactive frontends (Discord, Terminal) to AI-powered session backends. It includes sufficient detail to recreate C4 diagrams and understand the system's design.

---

## Table of Contents

1. [System Overview](#system-overview)
2. [C4 Model](#c4-model)
   - [Level 1: System Context](#level-1-system-context)
   - [Level 2: Container Diagram](#level-2-container-diagram)
   - [Level 3: Component Diagrams](#level-3-component-diagrams)
3. [Package Architecture](#package-architecture)
4. [Core Protocols](#core-protocols)
5. [Data Flow Diagrams](#data-flow-diagrams)
6. [State Management](#state-management)
7. [Key Architectural Patterns](#key-architectural-patterns)
8. [Deployment Architecture](#deployment-architecture)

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
                     ┌────────────────────────────────┐
                     │  interface SessionBackend {    │
                     │    start(): Promise<void>      │
                     │    stop(): Promise<void>       │
                     │    inject(input): Promise<void>│
                     │    onEvent(callback): void     │
                     │  }                             │
                     └────────────────────────────────┘
                                    │
            ┌───────────────────────┼───────────────────────┐
            │                       │                       │
            ▼                       ▼                       ▼
   ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
   │   AGENT SDK     │    │       PI        │    │   MOCK/REPLAY   │
   │    SESSION      │    │    SESSION      │    │    SESSION      │
   │                 │    │                 │    │                 │
   │  ┌───────────┐  │    │  ┌───────────┐  │    │  ┌───────────┐  │
   │  │  Wrapper  │  │    │  │  Process  │  │    │  │  JSONL    │  │
   │  │  around   │  │    │  │  Manager  │  │    │  │  Reader   │  │
   │  │ @anthropic│  │    │  │           │  │    │  │           │  │
   │  │ /agent-sdk│  │    │  │  Spawns   │  │    │  │  Replays  │  │
   │  └───────────┘  │    │  │  `pi`     │  │    │  │  recorded │  │
   │                 │    │  │  process  │  │    │  │  events   │  │
   │  Direct API     │    │  └───────────┘  │    │  └───────────┘  │
   │  calls to       │    │                 │    │                 │
   │  Anthropic      │    │  ┌───────────┐  │    │  Deterministic  │
   │                 │    │  │  Stdout   │  │    │  testing        │
   │  Event stream   │    │  │  Parser   │  │    │                 │
   │  via callbacks  │    │  │  (JSONL)  │  │    │                 │
   │                 │    │  └───────────┘  │    │                 │
   └─────────────────┘    └─────────────────┘    └─────────────────┘
```

---

## Package Architecture

### Monorepo Structure

```
control-plane/
├── packages/
│   ├── shared/              # @lherron/shared - Core types
│   ├── protocol/            # @lherron/protocol - Zod schemas
│   ├── control-plane/       # @lherron/control-plane - Main server
│   ├── gateway-core/        # @lherron/gateway-core - WS client lib
│   ├── gateway-discord/     # @lherron/gateway-discord - Discord adapter
│   ├── gateway-terminal/    # @lherron/gateway-terminal - Terminal adapter
│   ├── hooks-runtime/       # @lherron/hooks-runtime - Hook utilities
│   ├── hooks-bin/           # @lherron/hooks-bin - rex-hook binary
│   ├── session-agent-sdk/   # @lherron/session-agent-sdk - Agent SDK backend
│   ├── session-pi/          # @lherron/session-pi - Pi backend
│   ├── sidecar/             # @lherron/sidecar - Master/Blaster triage
│   └── cli/                 # @lherron/cli - CLI tools
├── tests/
│   ├── integration/         # Integration tests
│   └── fixtures/            # Test fixtures (transcripts)
└── scripts/                 # Utility scripts
```

### Dependency Graph

```
                              ┌─────────────┐
                              │   shared    │
                              │  (types)    │
                              └──────┬──────┘
                                     │
                              ┌──────▼──────┐
                              │  protocol   │
                              │  (schemas)  │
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
| `shared` | Core type definitions | `Envelope`, `NormalizedInput`, `RenderFrame`, `Run`, `SessionEvent` |
| `protocol` | Runtime validation schemas | Zod schemas for all messages |
| `control-plane` | Central orchestration | Express server, services |
| `gateway-core` | Gateway utilities | `GatewayWsClient`, envelope helpers |
| `gateway-discord` | Discord integration | Discord.js bot, renderer |
| `gateway-terminal` | Terminal integration | Ghostty/terminal interface |
| `hooks-runtime` | Hook utilities | HTTP client, stdin parsing |
| `hooks-bin` | Claude Code hook | `rex-hook` binary entry |
| `session-agent-sdk` | Agent SDK wrapper | `AgentSdkSession` class |
| `session-pi` | Pi process wrapper | `PiSession` class |
| `sidecar` | Message triage | `HybridTriageService`, `MasterSession` |
| `cli` | Administrative CLI | Space/binding management |

---

## Core Protocols

### Envelope Format

All messages use a standardized envelope wrapper:

```typescript
interface Envelope<T = unknown> {
  v: 1;                    // Protocol version
  id: string;              // Unique message ID (ULID)
  ts: number;              // Unix timestamp (ms)
  type: string;            // Message type identifier
  trace?: string;          // Trace ID for correlation
  payload: T;              // Type-specific payload
}
```

### Message Types

#### Gateway → Control Plane

| Type | Description | Payload |
|------|-------------|---------|
| `gateway.hello` | Gateway registration | `{ gatewayId, capabilities }` |
| `gateway.input` | User message | `NormalizedInput` |
| `gateway.action` | Button/interaction | `{ actionId, runId, decision }` |
| `gateway.cancel` | Cancel request | `{ runId }` |

#### Control Plane → Gateway

| Type | Description | Payload |
|------|-------------|---------|
| `cp.hello` | Registration ack | `{ cpVersion }` |
| `cp.render` | UI update | `RenderFrame` |
| `cp.error` | Error notification | `{ code, message }` |

### NormalizedInput

Platform-agnostic input from any gateway:

```typescript
interface NormalizedInput {
  text: string;                      // User message text
  attachments?: Attachment[];        // File attachments
  author: {
    id: string;                      // Platform user ID
    name: string;                    // Display name
    isBot: boolean;                  // Bot flag
  };
  conversation: {
    channelId: string;               // Platform channel ID
    threadId?: string;               // Thread ID if applicable
  };
  source: {
    platform: 'discord' | 'slack' | 'terminal';
    gatewayId: string;               // Gateway identifier
    messageId: string;               // Platform message ID
  };
  replyTo?: string;                  // Reply reference
}
```

### RenderFrame

UI-agnostic intermediate representation for rendering:

```typescript
interface RenderFrame {
  runId: string;                     // Run identifier
  phase: RenderPhase;                // Current phase
  status?: string;                   // Status text
  content?: RenderContent;           // Main content
  actions?: RenderAction[];          // Interactive buttons
  metadata?: Record<string, unknown>;// Additional data
}

type RenderPhase =
  | 'queued'      // Waiting in queue
  | 'progress'    // In progress
  | 'permission'  // Awaiting approval
  | 'final'       // Completed
  | 'error';      // Error state

interface RenderAction {
  id: string;                        // Action identifier
  label: string;                     // Button text
  style: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
}
```

### Session Events

Events emitted by session backends:

```typescript
type SessionEvent =
  | { type: 'run_queued'; runId: string; input: NormalizedInput }
  | { type: 'run_started'; runId: string }
  | { type: 'tool_execution_started'; toolName: string; args: unknown }
  | { type: 'tool_execution_completed'; toolName: string; result: unknown }
  | { type: 'permission_requested'; toolName: string; args: unknown }
  | { type: 'permission_resolved'; decision: 'allow' | 'deny' }
  | { type: 'text_delta'; content: string }
  | { type: 'run_completed'; runId: string }
  | { type: 'run_failed'; runId: string; error: string };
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
     │                     │  2. gateway.input  │                 │
     │                     │   (NormalizedInput)│                 │
     │                     │───────────────────▶│                 │
     │                     │                    │                 │
     │                     │                    │  3. Check queue │
     │                     │                    │─────────┐       │
     │                     │                    │         │       │
     │                     │                    │◀────────┘       │
     │                     │                    │                 │
     │                     │  4. cp.render      │                 │
     │                     │   (phase: queued)  │                 │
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
     │                     │  8. cp.render      │                 │
     │                     │   (phase: progress)│                 │
     │                     │◀───────────────────│                 │
     │                     │                    │                 │
     │  9. Progress update │                    │                 │
     │◀────────────────────│                    │                 │
     │                     │                    │                 │
     │                     │                    │  10. Complete   │
     │                     │                    │◀────────────────│
     │                     │                    │                 │
     │                     │  11. cp.render     │                 │
     │                     │    (phase: final)  │                 │
     │                     │◀───────────────────│                 │
     │                     │                    │                 │
     │  12. Final response │                    │                 │
     │◀────────────────────│                    │                 │
     │                     │                    │                 │
```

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
       │                    │                   │  3. cp.render   │              │
       │                    │                   │  (permission)   │              │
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
       │                    │                   │     action      │              │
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
    │                      │  gateway.input    │                  │
    │                      │──────────────────▶│                  │
    │                      │                   │                  │
    │                      │                   │  Sidecar triage  │
    │                      │                   │─────────┐        │
    │                      │                   │  MASTER │        │
    │                      │                   │◀────────┘        │
    │                      │                   │                  │
    │                      │  cp.render        │                  │
    │                      │  (Master response)│                  │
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
    │                      │  gateway.input    │                  │
    │                      │──────────────────▶│                  │
    │                      │                   │                  │
    │                      │                   │  Sidecar triage  │
    │                      │                   │─────────┐        │
    │                      │                   │ BLASTER │        │
    │                      │                   │◀────────┘        │
    │                      │                   │                  │
    │                      │                   │  inject()        │
    │                      │                   │─────────────────▶│
    │                      │                   │                  │
    │                      │                   │  Events stream   │
    │                      │                   │◀─────────────────│
    │                      │                   │                  │
    │                      │  cp.render        │                  │
    │                      │  (via BLASTER)    │                  │
    │                      │◀──────────────────│                  │
    │                      │                   │                  │
    │  Full response       │                   │                  │
    │  via BLASTER bot     │                  │                  │
    │◀─────────────────────│                   │                  │
    │                      │                   │                  │
```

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

### Run State Machine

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

### Session Lifecycle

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

## WorkItem Coordination Model

WorkItem is a **coordination hub** that enables multi-agent collaboration on WRKQ tasks. It bridges the WRKQ task management system with the control plane's run lifecycle.

### Conceptual Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        WORKITEM COORDINATION MODEL                           │
└─────────────────────────────────────────────────────────────────────────────┘

                              ┌─────────────────┐
                              │   WRKQ Task     │
                              │   (Node-at-rest)│
                              │                 │
                              │  Canonical      │
                              │  workflow state │
                              └────────┬────────┘
                                       │ cp_work_item_id
                                       ▼
                         ┌─────────────────────────────┐
                         │        WORK ITEM            │
                         │   (Coordination Hub)        │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │     Blackboard      │   │
                         │  │  (Shared context)   │   │
                         │  └─────────────────────┘   │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │   Role Bindings     │   │
                         │  │  (Allowed roles)    │   │
                         │  └─────────────────────┘   │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │      Locks          │   │
                         │  │  (Concurrency)      │   │
                         │  └─────────────────────┘   │
                         └─────────────┬───────────────┘
                                       │
              ┌────────────────────────┼────────────────────────┐
              │                        │                        │
              ▼                        ▼                        ▼
      ┌──────────────┐        ┌──────────────┐        ┌──────────────┐
      │    Run 1     │        │    Run 2     │        │    Run N     │
      │  (Triager)   │        │(Implementer) │        │  (Reviewer)  │
      │              │        │              │        │              │
      │  kind:triage │        │ kind:impl    │        │ kind:review  │
      └──────────────┘        └──────────────┘        └──────────────┘
```

### Why WorkItem?

The WRKQ system uses scalar fields (`cp_run_id`, `cp_session_id`, `run_status`) to track which run is working on a task. This model breaks with parallel execution:

- **Single run**: Scalar `cp_run_id` = OK
- **Multiple parallel runs**: Scalar `cp_run_id` cannot represent reality

WorkItem solves this by:
1. Being a **stable pointer** (`cp_work_item_id`) on the WRKQ task that doesn't change
2. Supporting **multiple runs** per WorkItem with role-based coordination
3. Providing **locks** for concurrency control over shared resources
4. Offering a **blackboard** for runs to share context

### Legacy Field Status

The following WRKQ task fields are **deprecated as canonical sources**:

| Field | Status | Notes |
|-------|--------|-------|
| `cp_run_id` | Legacy | Last-run pointer for UI compatibility only |
| `cp_session_id` | Legacy | Last-session pointer for UI compatibility only |
| `run_status` | Legacy | Derived from run state, not authoritative |
| `cp_work_item_id` | **Current** | Stable pointer to WorkItem coordination hub |

### Role System

WorkItem uses a role-based coordination model:

```typescript
type RoleName = 'coordinator' | 'triager' | 'implementer' | 'reviewer' | 'tester';
type RunKind = 'triage' | 'implement' | 'review' | 'test' | 'fix' | 'coordinator';

interface RoleDefinition {
  roleName: RoleName;
  allowedKinds: RunKind[];           // What run kinds this role can perform
  requiredLocks: LockResource[];      // Locks needed for this role
  concurrencyLimit: number;           // Max concurrent runs for this role
}
```

**Role → Kind mapping** (MVP hard-coded):

| Role | Allowed Kinds | Required Locks |
|------|---------------|----------------|
| coordinator | coordinator | wrkq_task_write |
| triager | triage | wrkq_task_write |
| implementer | implement, fix | repo_write, wrkq_task_write |
| reviewer | review | repo_read |
| tester | test | repo_read, integration |

### Lock Management

Locks prevent conflicting access to shared resources:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            LOCK RESOURCES                                    │
└─────────────────────────────────────────────────────────────────────────────┘

    Resource          Mode      Purpose
    ─────────────────────────────────────────────────────────────────────
    wrkq_task_write   Exclusive  Modify WRKQ task state/meta
    repo_write        Exclusive  Write to repository (git changes)
    repo_read         Shared     Read repository (multiple readers OK)
    integration       Exclusive  Run integration tests (one at a time)
```

**Lock compatibility matrix:**

| | Shared | Exclusive |
|---|---|---|
| **Shared** | ✓ Compatible | ✗ Conflict |
| **Exclusive** | ✗ Conflict | ✗ Conflict |

### Extended Run Model

Runs attached to WorkItems include additional fields:

```typescript
interface WorkItemRun extends Run {
  workItemId: string;           // FK to WorkItem
  kind: RunKind;                // What type of work
  roleName: RoleName;           // Which role is performing
  parentRunId?: string;         // For hierarchical runs (coordinator → worker)
  workspaceId?: string;         // Which workspace/worktree
  lastHeartbeatAt?: number;     // For stalled run detection
}
```

### WorkItem Event Stream

WorkItems emit events for coordination:

```typescript
type WorkItemEvent =
  | { type: 'run_started'; runId: string; kind: RunKind }
  | { type: 'run_completed'; runId: string; result: 'success' | 'failure' }
  | { type: 'lock_acquired'; lockId: string; resource: string }
  | { type: 'lock_released'; lockId: string }
  | { type: 'blackboard_updated'; patch: object }
  | { type: 'note'; payload: object };
```

Events are streamed via SSE at `GET /admin/work-items/:id/events?stream=true`.

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/admin/work-items/by-wrkq` | Create/get WorkItem for WRKQ task |
| GET | `/admin/work-items` | List WorkItems |
| GET | `/admin/work-items/:id` | Get WorkItem with derived status |
| PATCH | `/admin/work-items/:id` | Update blackboard/archive |
| POST | `/admin/work-items/:id/runs` | Start a run with role validation |
| GET | `/admin/work-items/:id/runs` | List runs for WorkItem |
| POST | `/admin/work-items/:id/locks` | Acquire lock |
| POST | `/admin/work-items/:id/locks/:lockId/renew` | Renew lock TTL |
| POST | `/admin/work-items/:id/locks/:lockId/release` | Release lock |
| GET | `/admin/work-items/:id/events` | List/stream events |
| POST | `/admin/work-items/:id/events` | Append event |

---

## Key Architectural Patterns

### 1. Event-Driven Architecture

The system uses an event hub for decoupled communication:

```typescript
// Event subscription
eventHub.subscribe('session.*', (event) => {
  // Handle all session events
});

// Event publication
eventHub.publish('session.run_started', { runId, sessionId });
```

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

The sidecar uses pluggable triage strategies:

```typescript
interface TriageStrategy {
  classify(input: NormalizedInput): Promise<TriageDecision>;
}

type TriageDecision =
  | { route: 'master'; response: string }
  | { route: 'blaster' };

// Strategies
class RulesTriageStrategy implements TriageStrategy { }
class LLMTriageStrategy implements TriageStrategy { }
class HybridTriageStrategy implements TriageStrategy { }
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

### Environment Configuration

| Variable | Dev Value | Prod Value | Description |
|----------|-----------|------------|-------------|
| `CP_PORT` | 18420 | 8420 | Control plane port |
| `CP_TOKEN` | dev | (secure) | Authentication token |
| `CP_STATE_DIR` | ~/.control-plane/state | /var/lib/cp/state | State directory |
| `LOG_LEVEL` | debug | info | Logging verbosity |

---

## Appendix: Type Reference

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
  text: string;
  attachments?: Attachment[];
  author: Author;
  conversation: Conversation;
  source: Source;
  replyTo?: string;
}

// UI-agnostic render output
export interface RenderFrame {
  runId: string;
  phase: RenderPhase;
  status?: string;
  content?: RenderContent;
  actions?: RenderAction[];
  metadata?: Record<string, unknown>;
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

### Protocol Schemas (from `packages/protocol/src/`)

```typescript
// Gateway hello
export const GatewayHelloSchema = z.object({
  gatewayId: z.string(),
  capabilities: z.array(z.string()).optional(),
});

// Gateway input
export const GatewayInputSchema = z.object({
  input: NormalizedInputSchema,
  projectId: z.string().optional(),
});

// Gateway action
export const GatewayActionSchema = z.object({
  actionId: z.string(),
  runId: z.string(),
  decision: z.enum(['allow', 'deny']).optional(),
});

// CP render
export const CpRenderSchema = z.object({
  frame: RenderFrameSchema,
  target: z.object({
    gatewayId: z.string(),
    channelId: z.string(),
    threadId: z.string().optional(),
  }),
});
```

---

## Appendix: C4 Diagram Metadata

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

*Document generated from codebase analysis. Last updated: 2025*

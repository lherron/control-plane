# Control Plane Graph Research

## System Components (High-Level)

```mermaid
graph TD
  %% Clients / UIs
  AdminUI["Admin UI (packages/admin-ui)"]
  CLI["CLI (packages/cli)"]

  %% Core
  CP["Control Plane (packages/control-plane)"]
  Shared["Shared Types/Protocols (packages/shared, packages/protocol)"]

  %% Gateways
  GatewayCore["Gateway Core (packages/gateway-core)"]
  DiscordGW["Discord Gateway (packages/gateway-discord)"]
  TerminalGW["Terminal Gateway (packages/gateway-terminal)"]

  %% Sessions / Runs
  RunMgr["Run Manager (control-plane)"]
  SessionRepo["Session Repo (control-plane)"]
  SessionBackends["Session Backends\n(session-pi, session-agent-sdk, playback)"]

  %% Hooks / Tools / Skills
  HooksRuntime["Hooks Runtime (packages/hooks-runtime)"]
  HooksBin["rex-hook (packages/hooks-bin)"]
  AgentSpaces["Agent Spaces (packages/agent-spaces integration)"]
  ProjectCode["Project Code Store/Materializer"]

  %% WRKQ
  WrkqRouter["WRKQ Router (control-plane /admin/wrkq)"]
  WrkqCLI["wrkq / wrkqadm CLI"]
  WrkqDB["WRKQ DB (per-project)"]

  %% Infra
  EventHub["Event Hub / Ledger / Recordings"]
  Sidecar["Sidecar (packages/sidecar)"]
  TextViewer["Text Viewer (packages/text-viewer)"]

  %% Relationships
  AdminUI -->|HTTP /admin| CP
  CLI -->|HTTP /admin| CP
  CP --> Shared

  GatewayCore <-->|WS/Events| CP
  DiscordGW --> GatewayCore
  TerminalGW --> GatewayCore

  CP --> RunMgr
  CP --> SessionRepo
  CP --> SessionBackends

  CP --> ProjectCode
  ProjectCode --> HooksRuntime
  HooksRuntime --> HooksBin

  CP --> AgentSpaces

  CP --> WrkqRouter
  WrkqRouter --> WrkqCLI
  WrkqCLI --> WrkqDB

  CP --> EventHub
  Sidecar --> CP
  TextViewer --> CP
```

## Data Object DAG (Control Plane + WRKQ)

```mermaid
graph TD
  %% Core objects
  Gateway["Gateway"]
  Binding["Binding"]
  Project["Project"]
  AgentSpace["Agent Space"]
  ProjectCode["Project Code (skills/hooks/tools)"]
  Session["Session"]
  Run["Run"]

  %% WRKQ
  WrkqContainer["WRKQ Container Tree"]
  WrkqTask["WRKQ Task"]
  WrkqComment["WRKQ Comment"]
  WrkqRelation["WRKQ Task Relation"]

  %% Runtime overlays
  Injection["Injection (skill/hook/tool)"]
  PromptPatch["Prompt Patch"]
  SessionEvent["Session Event"]
  LedgerEvent["Ledger Event"]
  Recording["Recording"]

  %% Relationships
  Gateway -->|routes| Binding
  Binding -->|projectId| Project
  Binding -->|sessionId (optional)| Session
  Gateway -->|gatewayMeta| Session

  Project -->|agentSpaces[]| AgentSpace
  Project -->|code registry| ProjectCode
  Project -->|owns| Session
  Session -->|spawns| Run
  Project -->|detached run| Run

  Session -->|scope=session| Injection
  Run -->|scope=run| Injection
  Session -->|scope=session| PromptPatch
  Run -->|scope=run| PromptPatch
  Session -->|events| SessionEvent

  Project -->|wrkq root| WrkqContainer
  WrkqContainer -->|contains| WrkqTask
  WrkqTask -->|comments| WrkqComment
  WrkqTask -->|relations (blocks/relates/duplicates)| WrkqRelation
  WrkqRelation -->|to| WrkqTask

  WrkqTask -->|cp_project_id| Project
  WrkqTask -->|cp_session_id| Session
  WrkqTask -->|cp_run_id| Run

  SessionEvent -->|ledgered as| LedgerEvent
  Run -->|records| Recording
```

## System Analysis

### Control Plane as the Hub

Based on the routing and service layout in `packages/control-plane`, the control plane (CP) is the
hub for both configuration and execution. It exposes `/admin` APIs for management and uses a
gateway server (via `gateway-core`) for real-time runtime traffic. Most other packages either
feed data into CP (gateways, sidecar, CLI, admin UI) or are invoked by CP (session backends,
hooks runtime, WRKQ CLI).

Key implications:
- CP owns the canonical in-memory state for projects, sessions, runs, and bindings.
- CP mediates between runtime traffic (gateways) and management/configuration traffic (admin APIs).
- The shared types/protocols in `packages/shared` and `packages/protocol` act as the contract
  boundary between CP and its clients/adapters.

### Primary Interfaces

- **Admin UI / CLI**: communicate over HTTP (`/admin`) with token auth (`x-cp-token`).
- **Gateways**: connect over WebSocket to CP via `gateway-core` for live message flow.
- **Sidecar**: can route input through CP, influencing whether messages are handled by a sidecar
  workflow or routed into the run manager.
- **WRKQ**: task management is proxied via CP, which shells out to `wrkq`/`wrkqadm` CLI against
  per-project SQLite databases.

### Core Data Model (from code + API)

**Project**
- Root configuration unit (`projectId`, `rootDir`, session backend, permission policy).
- Owns `agentSpaces[]` and inline project code (skills/hooks/tools).
- Optional WRKQ settings (`wrkqDbPath`, `wrkqEnabled`, `wrkqDisplayName`).

**Binding**
- Maps a gateway conversation to a project (optionally to a specific session).
- Acts as the routing rule for incoming gateway traffic.

**Session**
- Canonical CP session record per project.
- Associated with a backend (pi, agent-sdk, playback, etc.).
- Tracks gateway metadata (channel/thread) when relevant.

**Run**
- Execution instance tied to a project and optionally a session.
- Status progression tracked in CP and exposed via admin APIs.

**Agent Spaces**
- External composable configuration (from `~/.asp/spaces` by default).
- CP materializes/merges configured spaces into a temporary output dir for runtime use.

**Project Code (skills/hooks/tools)**
- Stored and enabled/disabled per project.
- Materialized by CP and executed via hooks runtime when relevant.

**WRKQ Tasks**
- Task objects in per-project WRKQ databases.
- Tasks can carry CP linkage fields (`cp_project_id`, `cp_session_id`, `cp_run_id`) so that tasks
  can be traced to CP objects.
- Containers provide a project-specific hierarchy (tree) that tasks live under.

### Execution Flow (Typical)

1. A gateway (Discord/terminal) receives a message and forwards it via `gateway-core` to CP.
2. CP resolves the target project via bindings and may resolve or create a session.
3. CP enqueues a run with normalized input.
4. A session backend (pi, agent-sdk, playback) executes the run.
5. CP emits events (session events, ledger entries) and records output (recordings).
6. Admin UI/CLI can query state via `/admin` APIs; gateways receive updates via WS.

### WRKQ Integration (Control Plane Facade)

CP exposes `/admin/wrkq` endpoints and brokers requests to WRKQ CLI:
- **Container trees** are built by scanning the WRKQ DB and converting to a hierarchy.
- **Tasks** can be listed per project or cross-project; cross-project requests may use an index
  (optional) or fall back to direct per-project CLI scans.
- **Cross-links**: CP can correlate tasks to projects/sessions/runs via WRKQ task fields.

Operationally:
- WRKQ is optional per project (enabled + db path).
- If WRKQ is misconfigured or the CLI fails, CP can return errors or empty results depending on
  the endpoint and error mode.

### Runtime Overlays

CP supports runtime modifications that are scoped to either the session or run:
- **Injections**: skills/hooks/tools inserted at runtime.
- **Prompt patches**: prompt modifications applied at session/run scope.
- These are exposed through admin APIs and should be treated as transient overlays on top of the
  project baseline configuration.

### Observability and Auditability

CP appears to log a stream of events into a ledger, with supporting endpoints for tailing and
dumping. Session events and recordings give more detailed traces of runtime behavior.

Implications:
- The ledger serves as an audit trail for lifecycle events (runs, permissions, code changes).
- Debug endpoints (e.g., `/debug/ledger`) can support incident investigation and replay.

### Security and Configuration Notes

- Admin and WRKQ endpoints require `x-cp-token`.
- Token is required for management actions like modifying projects, bindings, or tasks.
- Most state is local (in memory + state dirs); WRKQ state lives on disk per project.

### Observed Architectural Priorities

- **Local-first runtime**: CP works with local disks and local CLIs (wrkq) rather than a central DB.
- **Composable agent configuration**: agent-spaces and project code allow dynamic composition.
- **Traceability**: explicit linking fields in WRKQ tasks support correlation with runs/sessions.

### Open Questions / Follow-Ups

These were not fully answered from the graph research alone:
- Is there a durable store for sessions/runs beyond in-memory + optional run history?
- What is the expected retention policy for recordings and ledger entries?
- How does sidecar decisioning interact with runs (e.g., criteria for routing vs enqueuing)?
- What is the long-term plan for the optional WRKQ index service (currently optional)?

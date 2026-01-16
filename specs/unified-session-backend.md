# Unified Session Backend (session-agent-spaces)

**Status:** Draft
**Created:** 2025-01-15
**Author:** Claude

## Overview

This spec proposes consolidating `session-agent-sdk` and `session-pi` into a single `session-agent-spaces` backend. The unification pushes the abstraction boundary into `spaces-execution`, allowing control-plane to have one thin adapter regardless of underlying runtime.

## Problem Statement

Control-plane currently maintains two separate session backend packages:

```
packages/
├── session-agent-sdk/    # Wraps spaces-execution/AgentSession
│   ├── agent-sdk-backend.ts
│   ├── agent-session.ts
│   └── hooks-bridge.ts
│
└── session-pi/           # Wraps spaces-execution/PiSession
    ├── pi-backend.ts
    ├── pi-session.ts
    └── event-adapter.ts
```

Both implement the same `SessionBackend` interface and perform similar functions:
- Wrap an underlying session class from `spaces-execution`
- Map events to `RexSessionEvent`
- Integrate with CP's permission system
- Manage session lifecycle

This duplication:
- Increases maintenance burden
- Requires parallel changes when SessionBackend evolves
- Splits event normalization logic between CP and spaces-execution
- Makes adding new runtimes require new CP packages

## Goals

1. **Single CP package** - One `session-agent-spaces` backend in control-plane
2. **Unified interface in spaces-execution** - Common session abstraction
3. **Normalized event grammar** - Events normalized at source, not in CP
4. **Preserve runtime choice** - Projects still choose `agent-sdk` or `pi`
5. **No behavior changes** - Pure refactor, same external behavior

## Non-Goals

- Merging AgentSession and PiSession implementations
- Changing the SessionBackend interface
- Adding new session capabilities
- Deprecating either runtime

## Current Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      control-plane                              │
│                                                                 │
│  session-agent-sdk/           session-pi/                       │
│  ├─ AgentSDKBackend           ├─ PiSessionBackend               │
│  │   └─ event mapping         │   └─ event mapping              │
│  │   └─ permission adapter    │   └─ permission adapter         │
│  │                            │                                 │
│  └─ extends ───────┐          └─ wraps ─────────┐               │
│                    │                            │               │
└────────────────────┼────────────────────────────┼───────────────┘
                     │                            │
                     ▼                            ▼
┌─────────────────────────────────────────────────────────────────┐
│                      spaces-execution                           │
│                                                                 │
│  agent-sdk/AgentSession       pi-session/PiSession              │
│  ├─ SDK-specific events       ├─ Pi-specific events             │
│  ├─ SDK hooks protocol        ├─ Direct tool wrapping           │
│  └─ One per project           └─ Multiple per project           │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### Current Duplication

| Concern | session-agent-sdk | session-pi |
|---------|-------------------|------------|
| Event mapping | `processSDKMessage()` → RexEvent | `mapPiEventToRexEvent()` |
| Permission adapter | `HookEventBusAdapter` | `PiHookEventBusAdapter` |
| Backend class | `AgentSDKBackend` | `PiSessionBackend` |
| Session wrapper | `AgentSession` (extends) | `createPiSession()` |

The adapters are nearly identical:

```typescript
// session-agent-sdk/hooks-bridge.ts
interface HookEventBusAdapter {
  emitHook(projectId: ProjectId, hook: Record<string, unknown>): void;
  requestPermission(projectId: ProjectId, hook: Record<string, unknown>): Promise<HookPermissionResponse>;
  isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean;
}

// session-pi/pi-backend.ts
interface PiHookEventBusAdapter {
  emitHook(projectId: ProjectId, hook: Record<string, unknown>): void;
  requestPermission(projectId: ProjectId, hook: Record<string, unknown>): Promise<HookPermissionResponse>;
  isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean;
}
```

## Proposed Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      control-plane                              │
│                                                                 │
│  session-agent-spaces/                                          │
│  └─ AgentSpacesBackend                                          │
│      └─ implements SessionBackend                               │
│      └─ delegates to UnifiedSession                             │
│      └─ thin adapter (no event mapping)                         │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      spaces-execution                           │
│                                                                 │
│  session/                                                       │
│  ├─ UnifiedSession (interface)                                  │
│  ├─ UnifiedSessionEvent (normalized grammar)                    │
│  └─ PermissionHandler (interface)                               │
│                                                                 │
│  agent-sdk/AgentSession        pi-session/PiSession             │
│  └─ implements UnifiedSession  └─ implements UnifiedSession     │
│  └─ emits UnifiedSessionEvent  └─ emits UnifiedSessionEvent     │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

## Design

### 1. UnifiedSession Interface (spaces-execution)

```typescript
// spaces-execution/src/session/types.ts

/**
 * Normalized session interface implemented by all runtimes.
 */
interface UnifiedSession {
  /** Unique session identifier */
  readonly sessionId: string;

  /** Runtime kind for logging/debugging */
  readonly kind: 'agent-sdk' | 'pi';

  // Lifecycle
  start(): Promise<void>;
  stop(reason?: string): Promise<void>;
  isHealthy(): boolean;
  getState(): UnifiedSessionState;

  // Prompts
  sendPrompt(text: string, options?: PromptOptions): Promise<void>;

  // Events
  onEvent(callback: (event: UnifiedSessionEvent) => void): void;

  // Permissions
  setPermissionHandler(handler: PermissionHandler): void;
}

type UnifiedSessionState = 'idle' | 'running' | 'streaming' | 'stopped' | 'error';

interface PromptOptions {
  attachments?: AttachmentRef[];
  runId?: string;
  metadata?: Record<string, unknown>;
}
```

### 2. UnifiedSessionEvent Grammar (spaces-execution)

Adopt Pi's event grammar as the normalized format, aligned with
`@lherron/shared` core agent events:

```typescript
// spaces-execution/src/session/types.ts

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'media_ref'; url: string; mimeType?: string; filename?: string; alt?: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

interface Message {
  role: 'user' | 'assistant' | 'toolResult';
  content: ContentBlock[] | string;
}

interface ToolResult {
  content: ContentBlock[];
  details?: Record<string, unknown>;
}

type UnifiedSessionEvent =
  | AgentStartEvent
  | AgentEndEvent
  | TurnStartEvent
  | TurnEndEvent
  | MessageStartEvent
  | MessageUpdateEvent
  | MessageEndEvent
  | ToolExecutionStartEvent
  | ToolExecutionUpdateEvent
  | ToolExecutionEndEvent;

interface AgentStartEvent {
  type: 'agent_start';
  sessionId?: string;
  sdkSessionId?: string;
}

interface AgentEndEvent {
  type: 'agent_end';
  sessionId?: string;
  sdkSessionId?: string;
  reason?: string;
}

interface TurnStartEvent {
  type: 'turn_start';
  turnId?: string;
}

interface TurnEndEvent {
  type: 'turn_end';
  turnId?: string;
  toolResults?: Array<{
    toolUseId: string;
    result: ToolResult;
  }>;
}

interface MessageStartEvent {
  type: 'message_start';
  messageId?: string;
  message: Message;
}

interface MessageUpdateEvent {
  type: 'message_update';
  messageId?: string;
  textDelta?: string;
  contentBlocks?: ContentBlock[];
}

interface MessageEndEvent {
  type: 'message_end';
  messageId?: string;
  message?: Message;
}

interface ToolExecutionStartEvent {
  type: 'tool_execution_start';
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
}

interface ToolExecutionUpdateEvent {
  type: 'tool_execution_update';
  toolUseId: string;
  message?: string;
  partialOutput?: string;
}

interface ToolExecutionEndEvent {
  type: 'tool_execution_end';
  toolUseId: string;
  toolName: string;
  result: ToolResult;
  isError?: boolean;
  durationMs?: number;
}
```

### 3. PermissionHandler Interface (spaces-execution)

```typescript
// spaces-execution/src/session/permissions.ts

interface PermissionHandler {
  /**
   * Request permission to use a tool.
   * Returns the decision and any modified input.
   */
  requestPermission(request: PermissionRequest): Promise<PermissionResult>;

  /**
   * Check if a tool is auto-allowed (no permission prompt needed).
   */
  isAutoAllowed(toolName: string): boolean;
}

interface PermissionRequest {
  toolName: string;
  toolUseId: string;
  input: unknown;
  summary?: string;
}

interface PermissionResult {
  allowed: boolean;
  modifiedInput?: unknown;
  reason?: string;
}
```

### 4. Update AgentSession to Implement UnifiedSession

```typescript
// spaces-execution/src/agent-sdk/agent-session.ts

import type { UnifiedSession, UnifiedSessionEvent, PermissionHandler } from '../session/index.js';

export class AgentSession implements UnifiedSession {
  readonly kind = 'agent-sdk' as const;

  private eventCallback?: (event: UnifiedSessionEvent) => void;
  private permissionHandler?: PermissionHandler;

  // ... existing implementation ...

  onEvent(callback: (event: UnifiedSessionEvent) => void): void {
    this.eventCallback = callback;
  }

  setPermissionHandler(handler: PermissionHandler): void {
    this.permissionHandler = handler;
    // Wire into HooksBridge
    this.hooksBridge.setPermissionHandler(handler);
  }

  // Internal: map SDK messages to UnifiedSessionEvent
  private emitEvent(event: UnifiedSessionEvent): void {
    this.eventCallback?.(event);
  }

  // Called from message processing loop
  private handleSDKMessage(msg: SDKMessage): void {
    const event = this.mapSDKMessageToEvent(msg);
    if (event) {
      this.emitEvent(event);
    }
  }

  private mapSDKMessageToEvent(msg: SDKMessage): UnifiedSessionEvent | null {
    // Move processSDKMessage() logic here
    // Return normalized UnifiedSessionEvent
  }
}
```

### 5. Update PiSession to Implement UnifiedSession

```typescript
// spaces-execution/src/pi-session/pi-session.ts

import type { UnifiedSession, UnifiedSessionEvent, PermissionHandler } from '../session/index.js';

export class PiSession implements UnifiedSession {
  readonly kind = 'pi' as const;

  private eventCallback?: (event: UnifiedSessionEvent) => void;
  private permissionHandler?: PermissionHandler;

  // ... existing implementation ...

  onEvent(callback: (event: UnifiedSessionEvent) => void): void {
    this.eventCallback = callback;
  }

  setPermissionHandler(handler: PermissionHandler): void {
    this.permissionHandler = handler;
    // Wire into tool execution
  }

  // Pi events are already close to UnifiedSessionEvent
  // Minimal mapping needed
  private emitEvent(piEvent: PiAgentSessionEvent): void {
    const event = this.mapPiEventToUnified(piEvent);
    this.eventCallback?.(event);
  }
}
```

### 6. Session Factory (spaces-execution)

```typescript
// spaces-execution/src/session/factory.ts

export type SessionKind = 'agent-sdk' | 'pi';

export interface CreateSessionOptions {
  kind: SessionKind;
  sessionId: string;
  cwd: string;

  // agent-sdk specific
  model?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';
  allowedTools?: string[];
  plugins?: PluginConfig[];

  // pi specific
  provider?: string;
  providerModel?: string;
  thinkingLevel?: 'none' | 'low' | 'medium' | 'high';
  extensions?: ExtensionConfig[];
}

export function createSession(options: CreateSessionOptions): UnifiedSession {
  switch (options.kind) {
    case 'agent-sdk':
      return new AgentSession({
        ownerId: options.sessionId,
        cwd: options.cwd,
        model: options.model ?? 'opus',
        allowedTools: options.allowedTools,
        plugins: options.plugins,
      });

    case 'pi':
      return createPiSession({
        sessionId: options.sessionId,
        cwd: options.cwd,
        provider: options.provider,
        model: options.providerModel,
        thinkingLevel: options.thinkingLevel,
        extensions: options.extensions,
      });

    default:
      throw new Error(`Unknown session kind: ${options.kind}`);
  }
}
```

### 7. AgentSpacesBackend (control-plane)

```typescript
// control-plane/packages/session-agent-spaces/src/agent-spaces-backend.ts

import type {
  ProjectConfig,
  ProjectId,
  SessionBackend,
  SessionId,
  SessionRecord,
  SessionStatus,
} from '@lherron/shared';
import {
  type CreateSessionOptions,
  type PermissionHandler,
  type UnifiedSession,
  type UnifiedSessionEvent,
  createSession,
} from 'spaces-execution';

export class AgentSpacesBackend implements SessionBackend {
  private readonly sessions = new Map<string, UnifiedSession>();

  constructor(
    private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
    private readonly permissionHandler: PermissionHandler,
    private readonly onEvent: (projectId: ProjectId, event: UnifiedSessionEvent, runId?: string) => void,
  ) {}

  async ensureStarted(project: ProjectConfig, sessionRecord?: SessionRecord): Promise<void> {
    const key = this.sessionKey(project.projectId, sessionRecord?.sessionId);
    const existing = this.sessions.get(key);

    if (existing?.isHealthy()) {
      return;
    }

    if (existing) {
      existing.stop('restarting');
      this.sessions.delete(key);
    }

    // Resolve session kind from project config
    const kind = this.resolveSessionKind(project);
    const options = this.buildSessionOptions(project, sessionRecord, kind);

    const session = createSession(options);

    // Wire up event forwarding
    session.onEvent((event) => {
      this.onEvent(project.projectId, event);
    });

    // Wire up permissions
    session.setPermissionHandler(this.permissionHandler);

    session.start();
    this.sessions.set(key, session);
  }

  async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
    const key = this.sessionKey(projectId, sessionId);
    const session = this.sessions.get(key);

    if (session) {
      session.stop(reason ?? 'restart requested');
      this.sessions.delete(key);
    }

    const project = this.getProject(projectId);
    if (project) {
      await this.ensureStarted(project);
    }
  }

  async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
    const key = this.sessionKey(projectId, sessionId);
    const session = this.sessions.get(key);
    const project = this.getProject(projectId);
    const kind = project ? this.resolveSessionKind(project) : 'agent-sdk';

    return {
      projectId,
      sessionId,
      healthy: session?.isHealthy() ?? false,
      backendKind: kind,
    };
  }

  async sendUserPrompt(
    projectId: ProjectId,
    text: string,
    opts?: { attachments?: AttachmentRef[]; runId?: string; sessionId?: SessionId }
  ): Promise<void> {
    const key = this.sessionKey(projectId, opts?.sessionId);
    const session = this.sessions.get(key);

    if (!session) {
      throw new Error(`No session for ${key}`);
    }

    session.sendPrompt(text, {
      attachments: opts?.attachments,
      runId: opts?.runId,
    });
  }

  private sessionKey(projectId: ProjectId, sessionId?: SessionId): string {
    return sessionId ? `${projectId}:${sessionId}` : projectId;
  }

  private resolveSessionKind(project: ProjectConfig): 'agent-sdk' | 'pi' {
    const backendKind = project.sessionBackend?.kind;
    if (backendKind === 'pi') return 'pi';
    return 'agent-sdk';
  }

  private buildSessionOptions(
    project: ProjectConfig,
    sessionRecord: SessionRecord | undefined,
    kind: 'agent-sdk' | 'pi'
  ): CreateSessionOptions {
    const sessionId = sessionRecord?.sessionId ?? project.projectId;

    if (kind === 'agent-sdk') {
      const backend = project.sessionBackend;
      return {
        kind: 'agent-sdk',
        sessionId,
        cwd: project.rootDir,
        model: backend?.kind === 'agent-sdk' ? backend.model : 'opus',
        allowedTools: backend?.kind === 'agent-sdk' ? backend.allowedTools : undefined,
      };
    }

    // pi
    const backend = project.sessionBackend;
    return {
      kind: 'pi',
      sessionId,
      cwd: project.rootDir,
      provider: backend?.kind === 'pi' ? backend.provider : undefined,
      providerModel: backend?.kind === 'pi' ? backend.model : undefined,
      thinkingLevel: backend?.kind === 'pi' ? backend.thinkingLevel : undefined,
    };
  }
}
```

### 8. Event Mapping to RexSessionEvent (control-plane)

```typescript
// control-plane/packages/session-agent-spaces/src/event-mapper.ts

import type { RexSessionEvent } from '@lherron/shared';
import type { UnifiedSessionEvent } from 'spaces-execution';

/**
 * Map UnifiedSessionEvent to RexSessionEvent.
 *
 * UnifiedSessionEvent is the normalized format from spaces-execution.
 * RexSessionEvent is CP's internal event format (mostly identical).
 */
export function mapToRexEvent(event: UnifiedSessionEvent): RexSessionEvent {
  // Most events pass through directly since we adopted Pi's grammar
  // which RexSessionEvent was based on.

  switch (event.type) {
    case 'agent_start':
    case 'agent_end':
    case 'turn_start':
    case 'turn_end':
    case 'message_start':
    case 'message_update':
    case 'message_end':
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end':
    case 'error':
      return event as RexSessionEvent;

    default:
      // Unknown event type - pass through
      return event as RexSessionEvent;
  }
}
```

## Migration Path

### Phase 1: Add UnifiedSession Interface (spaces-execution)

1. Create `spaces-execution/src/session/` module
2. Define `UnifiedSession`, `UnifiedSessionEvent`, `PermissionHandler`
3. Add `createSession()` factory
4. Export from package index

**No breaking changes** - existing code continues to work.

### Phase 2: Update AgentSession (spaces-execution)

1. Implement `UnifiedSession` interface on `AgentSession`
2. Move `processSDKMessage()` into `AgentSession.mapSDKMessageToEvent()`
3. Add `onEvent()` and `setPermissionHandler()` methods
4. Update tests

**Breaking change** - `AgentSession` gains new methods, signature changes.

### Phase 3: Update PiSession (spaces-execution)

1. Implement `UnifiedSession` interface on `PiSession`
2. Add event mapping (minimal - Pi events are already normalized)
3. Add `onEvent()` and `setPermissionHandler()` methods
4. Update tests

**Breaking change** - `PiSession` gains new methods.

### Phase 4: Create session-agent-spaces (control-plane)

1. Create new package `packages/session-agent-spaces/`
2. Implement `AgentSpacesBackend`
3. Add event mapper
4. Wire into CP startup

**Additive** - new package, doesn't break existing.

### Phase 5: Migrate SessionBackendRouter

1. Update `SessionBackendRouter` to use `AgentSpacesBackend`
2. Remove factory registrations for `agent-sdk` and `pi`
3. Add single factory for unified backend

**Breaking change** to internal wiring.

### Phase 6: Deprecate Old Packages

1. Mark `session-agent-sdk` as deprecated
2. Mark `session-pi` as deprecated
3. Update documentation
4. Remove in next major version

## Testing

### Unit Tests (spaces-execution)

- `AgentSession` emits correct `UnifiedSessionEvent` for SDK messages
- `PiSession` emits correct `UnifiedSessionEvent` for Pi events
- `createSession()` returns correct session type
- Permission handler integration works for both runtimes

### Unit Tests (control-plane)

- `AgentSpacesBackend` creates correct session kind from project config
- Events are forwarded to callback
- Permission requests are handled
- Session lifecycle (start, stop, restart) works

### Integration Tests

- E2E test with agent-sdk session
- E2E test with pi session
- Session switching based on project config
- Permission flow through unified interface

## Rollback Plan

If issues are discovered:

1. Keep `session-agent-sdk` and `session-pi` packages
2. Add `session-agent-spaces` as third option
3. Feature flag to choose old vs new backends
4. Gradual rollout per project

## Open Questions

1. **Event grammar ownership** - Should `UnifiedSessionEvent` live in `spaces-execution` or `@lherron/shared`?
   - Recommendation: `spaces-execution` owns it, CP re-exports or maps

2. **Permission handler location** - Should `PermissionHandler` be defined in spaces-execution?
   - Recommendation: Yes, it's part of the session contract

3. **Backward compatibility** - How long to maintain old packages?
   - Recommendation: One major version cycle (deprecated in N, removed in N+1)

4. **Multi-session support** - agent-sdk currently supports one session per project, pi supports multiple. Unify?
   - Recommendation: UnifiedSession supports multiple, agent-sdk implementation limits to one

## Related Documents

- Current session-agent-sdk: `packages/session-agent-sdk/`
- Current session-pi: `packages/session-pi/`
- spaces-execution AgentSession: `agents/spaces/packages/execution/src/agent-sdk/`
- spaces-execution PiSession: `agents/spaces/packages/execution/src/pi-session/`
- SessionBackend interface: `packages/shared/src/types.ts:853`

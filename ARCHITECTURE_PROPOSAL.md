# Rex Architecture Proposal v2.0

## Executive Summary

This proposal addresses three key requirements:
1. **Pluggable Gateway Architecture** - Separate Discord from control plane to support multiple UIs
2. **Sidecar Control Plane** - Agentic monitoring and out-of-band request processing using pi-agent
3. **Hooks Instrumentation Library** - Centralized observability, logging, and event ledger

---

## Current Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         @rex/bot                                │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────────────────┐ │
│  │ Discord.js  │  │ Express HTTP │  │ SessionManager (tmux)  │ │
│  │   Client    │  │   /event     │  │                        │ │
│  └──────┬──────┘  └──────┬───────┘  └───────────┬────────────┘ │
│         │                │                      │               │
│         └────────────────┴──────────────────────┘               │
│                          │                                      │
│              ┌───────────┴───────────┐                          │
│              │     StateManager      │                          │
│              │   (projects, msgs)    │                          │
│              └───────────────────────┘                          │
└─────────────────────────────────────────────────────────────────┘
                           ▲
                           │ HTTP POST /event
                           │
┌──────────────────────────┴──────────────────────────────────────┐
│                       @rex/hooks                                 │
│  [pre-tool-use] [post-tool-use] [permission-request] [stop]     │
└─────────────────────────────────────────────────────────────────┘
                           ▲
                           │ stdin/stdout
                           │
┌──────────────────────────┴──────────────────────────────────────┐
│                      Claude Code                                 │
│                   (running in tmux)                              │
└─────────────────────────────────────────────────────────────────┘
```

**Problems with Current Architecture:**
- Discord logic tightly coupled with control plane
- No interception point for agentic processing
- Hooks are fire-and-forget with minimal observability
- Adding new UI (Slack, terminal) requires rewriting bot

---

## Proposed Architecture

```
                                    ┌─────────────────────────────┐
                                    │      UI Gateways            │
                                    │  ┌─────────────────────────┐│
                                    │  │  @rex/gateway-discord   ││
                                    │  └───────────┬─────────────┘│
                                    │  ┌───────────┴─────────────┐│
                                    │  │  @rex/gateway-slack     ││
                                    │  │      (future)           ││
                                    │  └───────────┬─────────────┘│
                                    │  ┌───────────┴─────────────┐│
                                    │  │  @rex/gateway-terminal  ││
                                    │  │      (future)           ││
                                    │  └─────────────────────────┘│
                                    └──────────────┬──────────────┘
                                                   │
                                                   │ GatewayEvent
                                                   ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                            @rex/control-plane                                 │
│  ┌────────────────────┐  ┌────────────────────┐  ┌────────────────────────┐  │
│  │  GatewayRegistry   │  │   Orchestrator     │  │   SessionManager       │  │
│  │  (multi-gateway)   │  │  (message routing) │  │   (tmux sessions)      │  │
│  └─────────┬──────────┘  └─────────┬──────────┘  └───────────┬────────────┘  │
│            │                       │                         │               │
│            └───────────────────────┴─────────────────────────┘               │
│                                    │                                         │
│                       ┌────────────┴────────────┐                            │
│                       │     EventBus            │                            │
│                       │  (internal pub/sub)     │                            │
│                       └────────────┬────────────┘                            │
│                                    │                                         │
│            ┌───────────────────────┼───────────────────────┐                 │
│            ▼                       ▼                       ▼                 │
│  ┌─────────────────┐   ┌───────────────────┐   ┌───────────────────────┐    │
│  │ PermissionMgr   │   │   StateManager    │   │   HookEventRouter     │    │
│  │ (logic only)    │   │ (projects, state) │   │  (hook → handlers)    │    │
│  └─────────────────┘   └───────────────────┘   └───────────────────────┘    │
└──────────────────────────────────────────────────────────────────────────────┘
         │                                                      ▲
         │                                                      │
         │ ┌────────────────────────────────────────────────────┤
         │ │                                                    │
         ▼ ▼                                                    │
┌──────────────────────────────────────────────────────────────────────────────┐
│                             @rex/sidecar                                      │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                         SidecarAgent (pi-agent)                        │  │
│  │  ┌─────────────────┐  ┌─────────────────┐  ┌────────────────────────┐  │  │
│  │  │ MessageFilter   │  │  OOB Commands   │  │   Session Control      │  │  │
│  │  │ (intercept/     │  │  (expand,       │  │   (restart, pause,     │  │  │
│  │  │  transform)     │  │   summarize)    │  │    resume)             │  │  │
│  │  └─────────────────┘  └─────────────────┘  └────────────────────────┘  │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                    │                                          │
│                       ┌────────────┴────────────┐                             │
│                       │   InterceptorPipeline   │                             │
│                       └────────────┬────────────┘                             │
└────────────────────────────────────┼─────────────────────────────────────────┘
                                     │
                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                            @rex/hooks-core                                    │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                        HookProcessor                                   │  │
│  │  ┌─────────────────┐  ┌─────────────────┐  ┌────────────────────────┐  │  │
│  │  │  EventLedger    │  │   Middleware    │  │   Observability        │  │  │
│  │  │  (append-only   │  │   Pipeline      │  │   (metrics, traces,    │  │  │
│  │  │   event log)    │  │                 │  │    structured logs)    │  │  │
│  │  └─────────────────┘  └─────────────────┘  └────────────────────────┘  │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
                                     ▲
                                     │
┌────────────────────────────────────┴─────────────────────────────────────────┐
│                            @rex/hooks (CLI)                                   │
│  [pre-tool-use] [post-tool-use] [permission-request] [stop] [notification]   │
└──────────────────────────────────────────────────────────────────────────────┘
                                     ▲
                                     │ stdin/stdout
┌────────────────────────────────────┴─────────────────────────────────────────┐
│                              Claude Code                                      │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Package Structure

```
packages/
├── shared/              # @rex/shared (existing, extended)
│   ├── types.ts         # Core types (extended for new architecture)
│   ├── events.ts        # NEW: EventBus types and interfaces
│   ├── gateway.ts       # NEW: Gateway interface definitions
│   └── ...
│
├── hooks-core/          # @rex/hooks-core (NEW)
│   ├── processor.ts     # HookProcessor class
│   ├── middleware.ts    # Middleware pipeline
│   ├── ledger.ts        # EventLedger (append-only log)
│   ├── observability.ts # Metrics, traces, structured logging
│   └── index.ts
│
├── hooks/               # @rex/hooks (existing, refactored)
│   ├── index.ts         # CLI entry point
│   └── commands/        # Hook subcommands (use hooks-core)
│
├── gateway-core/        # @rex/gateway-core (NEW)
│   ├── interface.ts     # Gateway abstract interface
│   ├── registry.ts      # GatewayRegistry
│   ├── events.ts        # Gateway event types
│   └── index.ts
│
├── gateway-discord/     # @rex/gateway-discord (NEW, extracted from bot)
│   ├── client.ts        # Discord.js client wrapper
│   ├── message-builder.ts # ProgressMessage (from bot)
│   ├── permissions-ui.ts  # Reaction-based permissions
│   ├── attachments.ts   # Attachment handling
│   └── index.ts
│
├── control-plane/       # @rex/control-plane (NEW, extracted from bot)
│   ├── orchestrator.ts  # Main orchestration logic
│   ├── event-bus.ts     # Internal pub/sub
│   ├── session-mgr.ts   # tmux session management
│   ├── state-mgr.ts     # State management
│   ├── permission-mgr.ts # Permission logic (UI-agnostic)
│   ├── hook-router.ts   # Routes hook events to handlers
│   └── index.ts
│
├── sidecar/             # @rex/sidecar (NEW)
│   ├── agent.ts         # SidecarAgent using pi-agent
│   ├── transport.ts     # Custom AgentTransport
│   ├── interceptors/    # Message interceptors
│   │   ├── expand.ts    # "expand this concept"
│   │   ├── summarize.ts # "summarize conversation"
│   │   └── session.ts   # "restart session"
│   ├── pipeline.ts      # InterceptorPipeline
│   └── index.ts
│
├── cli/                 # @rex/cli (existing, updated)
│   └── ...
│
└── bot/                 # @rex/bot (DEPRECATED → thin wrapper)
    └── index.ts         # Backwards compat: starts control-plane + discord gateway
```

---

## Component Details

### 1. Gateway Interface (`@rex/gateway-core`)

```typescript
// packages/gateway-core/interface.ts

export interface GatewayConfig {
  id: string;
  type: 'discord' | 'slack' | 'terminal' | 'api';
}

export interface UserInput {
  id: string;
  gatewayId: string;
  projectId: string;
  content: string;
  attachments: Attachment[];
  metadata: Record<string, unknown>;
  timestamp: Date;
}

export interface GatewayOutput {
  type: 'progress' | 'final' | 'permission_request' | 'error';
  projectId: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export interface PermissionRequest {
  id: string;
  projectId: string;
  toolName: string;
  toolInput: unknown;
  timeout: number;
}

export interface PermissionResponse {
  requestId: string;
  decision: 'allow' | 'deny' | 'always_allow';
  message?: string;
}

export interface Gateway {
  readonly id: string;
  readonly type: string;

  // Lifecycle
  start(): Promise<void>;
  stop(): Promise<void>;

  // Input handling
  onInput(handler: (input: UserInput) => void): void;
  onPermissionResponse(handler: (response: PermissionResponse) => void): void;

  // Output
  sendProgress(projectId: string, output: GatewayOutput): Promise<void>;
  sendFinal(projectId: string, output: GatewayOutput): Promise<void>;
  requestPermission(request: PermissionRequest): Promise<void>;

  // Project management
  createChannel(projectId: string, name: string): Promise<string>;
  getChannelForProject(projectId: string): string | undefined;
}

export interface GatewayRegistry {
  register(gateway: Gateway): void;
  unregister(gatewayId: string): void;
  get(gatewayId: string): Gateway | undefined;
  getAll(): Gateway[];
  getForProject(projectId: string): Gateway | undefined;
}
```

### 2. Hooks Core Library (`@rex/hooks-core`)

```typescript
// packages/hooks-core/types.ts

export interface HookContext {
  hookType: HookEventType;
  projectId: string;
  toolUseId?: string;
  timestamp: Date;
  correlationId: string;  // For tracing
}

export interface HookMiddleware {
  name: string;
  priority: number;  // Lower = earlier
  process(
    context: HookContext,
    payload: unknown,
    next: () => Promise<HookResult>
  ): Promise<HookResult>;
}

export interface HookResult {
  proceed: boolean;
  modifiedPayload?: unknown;
  decision?: PermissionDecision;
  metadata?: Record<string, unknown>;
}

// packages/hooks-core/processor.ts

export class HookProcessor {
  private middlewares: HookMiddleware[] = [];
  private ledger: EventLedger;
  private observer: Observability;

  constructor(config: HookProcessorConfig) {
    this.ledger = new EventLedger(config.ledgerPath);
    this.observer = new Observability(config.observability);
  }

  use(middleware: HookMiddleware): this {
    this.middlewares.push(middleware);
    this.middlewares.sort((a, b) => a.priority - b.priority);
    return this;
  }

  async process(
    context: HookContext,
    payload: unknown
  ): Promise<HookResult> {
    const span = this.observer.startSpan('hook.process', {
      hookType: context.hookType,
      projectId: context.projectId,
    });

    try {
      // Log to ledger
      await this.ledger.append({
        type: 'hook_received',
        context,
        payload,
        timestamp: new Date(),
      });

      // Run middleware pipeline
      const result = await this.runPipeline(context, payload);

      // Log result
      await this.ledger.append({
        type: 'hook_processed',
        context,
        result,
        timestamp: new Date(),
      });

      span.end({ status: 'ok' });
      return result;
    } catch (error) {
      span.end({ status: 'error', error });
      throw error;
    }
  }

  private async runPipeline(
    context: HookContext,
    payload: unknown
  ): Promise<HookResult> {
    let index = 0;

    const next = async (): Promise<HookResult> => {
      if (index >= this.middlewares.length) {
        return { proceed: true };
      }

      const middleware = this.middlewares[index++];
      return middleware.process(context, payload, next);
    };

    return next();
  }
}

// packages/hooks-core/ledger.ts

export interface LedgerEntry {
  id: string;
  type: string;
  timestamp: Date;
  context?: HookContext;
  payload?: unknown;
  result?: HookResult;
  metadata?: Record<string, unknown>;
}

export class EventLedger {
  private stream: fs.WriteStream;

  constructor(path: string) {
    this.stream = fs.createWriteStream(path, { flags: 'a' });
  }

  async append(entry: Omit<LedgerEntry, 'id'>): Promise<string> {
    const id = crypto.randomUUID();
    const record: LedgerEntry = { id, ...entry };

    await new Promise<void>((resolve, reject) => {
      this.stream.write(JSON.stringify(record) + '\n', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    return id;
  }

  async *read(): AsyncIterable<LedgerEntry> {
    // Read and parse JSONL
  }

  async query(filter: LedgerFilter): Promise<LedgerEntry[]> {
    // Filter entries
  }
}

// packages/hooks-core/observability.ts

export interface ObservabilityConfig {
  enableMetrics: boolean;
  enableTracing: boolean;
  enableStructuredLogs: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export class Observability {
  private config: ObservabilityConfig;
  private metrics: Map<string, number> = new Map();

  log(level: string, message: string, data?: Record<string, unknown>): void {
    if (this.config.enableStructuredLogs) {
      console.log(JSON.stringify({
        level,
        message,
        timestamp: new Date().toISOString(),
        ...data,
      }));
    }
  }

  startSpan(name: string, attributes?: Record<string, unknown>): Span {
    const start = performance.now();
    return {
      end: (result?: { status: string; error?: unknown }) => {
        const duration = performance.now() - start;
        this.log('info', `span:${name}`, {
          duration,
          ...attributes,
          ...result,
        });
        this.incrementMetric(`span.${name}.count`);
        this.recordMetric(`span.${name}.duration`, duration);
      },
    };
  }

  incrementMetric(name: string, value = 1): void {
    this.metrics.set(name, (this.metrics.get(name) ?? 0) + value);
  }

  recordMetric(name: string, value: number): void {
    // In production, would send to metrics backend
    this.metrics.set(name, value);
  }

  getMetrics(): Record<string, number> {
    return Object.fromEntries(this.metrics);
  }
}
```

### 3. Sidecar Agent (`@rex/sidecar`)

```typescript
// packages/sidecar/agent.ts

import { Agent, AgentTransport, AgentEvent } from '@mariozechner/pi-agent-core';

export interface SidecarConfig {
  piAgentPath: string;
  systemPrompt: string;
  interceptors: Interceptor[];
}

export interface Interceptor {
  name: string;
  pattern: RegExp | ((input: string) => boolean);
  process(input: string, context: InterceptorContext): Promise<InterceptorResult>;
}

export interface InterceptorContext {
  projectId: string;
  sessionId: string;
  conversationHistory: Message[];
  controlPlane: ControlPlaneClient;
}

export interface InterceptorResult {
  action: 'passthrough' | 'transform' | 'block' | 'execute';
  transformedInput?: string;
  response?: string;
  sideEffects?: SideEffect[];
}

export interface SideEffect {
  type: 'restart_session' | 'pause_session' | 'notify_user' | 'log_event';
  payload: unknown;
}

export class SidecarAgent {
  private agent: Agent;
  private interceptors: Interceptor[];
  private controlPlane: ControlPlaneClient;

  constructor(config: SidecarConfig) {
    this.interceptors = config.interceptors;

    // Initialize pi-agent
    this.agent = new Agent({
      transport: new LocalTransport(config.piAgentPath),
      initialState: {
        systemPrompt: config.systemPrompt,
      },
    });
  }

  async processInput(
    input: string,
    context: InterceptorContext
  ): Promise<InterceptorResult> {
    // Check for OOB commands first
    const oobResult = await this.checkOOBCommands(input, context);
    if (oobResult) return oobResult;

    // Run through interceptor pipeline
    for (const interceptor of this.interceptors) {
      const matches = typeof interceptor.pattern === 'function'
        ? interceptor.pattern(input)
        : interceptor.pattern.test(input);

      if (matches) {
        const result = await interceptor.process(input, context);
        if (result.action !== 'passthrough') {
          return result;
        }
      }
    }

    return { action: 'passthrough' };
  }

  private async checkOOBCommands(
    input: string,
    context: InterceptorContext
  ): Promise<InterceptorResult | null> {
    const normalized = input.toLowerCase().trim();

    // "expand this concept" - use pi-agent to expand before sending
    if (normalized.startsWith('expand:') || normalized.includes('expand this')) {
      const concept = input.replace(/^expand:/i, '').trim();
      const expanded = await this.expandConcept(concept, context);
      return {
        action: 'transform',
        transformedInput: expanded,
      };
    }

    // "restart session" - kill and recreate tmux session
    if (normalized === 'restart session' || normalized === '/restart') {
      return {
        action: 'execute',
        response: 'Restarting Claude session...',
        sideEffects: [{
          type: 'restart_session',
          payload: { projectId: context.projectId },
        }],
      };
    }

    // "summarize" - summarize conversation
    if (normalized === 'summarize' || normalized === '/summary') {
      const summary = await this.summarizeConversation(context);
      return {
        action: 'block',
        response: summary,
      };
    }

    return null;
  }

  private async expandConcept(
    concept: string,
    context: InterceptorContext
  ): Promise<string> {
    // Use pi-agent to expand the concept
    const result = await this.agent.prompt(
      `Given the conversation context, expand on this concept with relevant details
       that would help Claude Code understand what the user wants:

       Concept: ${concept}

       Provide a clear, detailed expansion that can be sent to Claude Code.`,
    );

    await this.agent.waitForIdle();

    const messages = this.agent.state.messages;
    const lastAssistant = messages.findLast(m => m.role === 'assistant');

    return lastAssistant?.content?.[0]?.text ?? concept;
  }

  private async summarizeConversation(
    context: InterceptorContext
  ): Promise<string> {
    const history = context.conversationHistory
      .map(m => `${m.role}: ${m.content}`)
      .join('\n');

    await this.agent.prompt(
      `Summarize this conversation between user and Claude Code:

       ${history}

       Provide a concise summary of what was discussed and accomplished.`,
    );

    await this.agent.waitForIdle();

    const messages = this.agent.state.messages;
    const lastAssistant = messages.findLast(m => m.role === 'assistant');

    return lastAssistant?.content?.[0]?.text ?? 'Unable to generate summary.';
  }
}

// packages/sidecar/interceptors/expand.ts

export const expandInterceptor: Interceptor = {
  name: 'expand',
  pattern: /^(expand:|please expand|can you expand)/i,

  async process(input, context) {
    const concept = input.replace(/^(expand:|please expand|can you expand)\s*/i, '');

    // Use pi-agent to expand
    const agent = new Agent({
      transport: new LocalTransport(),
      initialState: {
        systemPrompt: `You are a helpful assistant that expands on concepts
                       to provide more context for a coding AI assistant.`,
      },
    });

    await agent.prompt(`Expand on this concept for a coding task: ${concept}`);
    await agent.waitForIdle();

    const expanded = agent.state.messages
      .findLast(m => m.role === 'assistant')?.content?.[0]?.text;

    return {
      action: 'transform',
      transformedInput: expanded ?? concept,
    };
  },
};
```

### 4. Control Plane (`@rex/control-plane`)

```typescript
// packages/control-plane/orchestrator.ts

export class Orchestrator {
  private gateways: GatewayRegistry;
  private sessions: SessionManager;
  private state: StateManager;
  private permissions: PermissionManager;
  private eventBus: EventBus;
  private sidecar?: SidecarAgent;
  private hookRouter: HookEventRouter;

  constructor(config: OrchestratorConfig) {
    this.gateways = new GatewayRegistry();
    this.sessions = new SessionManager(config.sessions);
    this.state = new StateManager(config.stateDir);
    this.permissions = new PermissionManager();
    this.eventBus = new EventBus();
    this.hookRouter = new HookEventRouter(this.eventBus);

    if (config.sidecar) {
      this.sidecar = new SidecarAgent(config.sidecar);
    }

    this.setupEventHandlers();
  }

  registerGateway(gateway: Gateway): void {
    this.gateways.register(gateway);

    // Wire up input handling
    gateway.onInput(async (input) => {
      await this.handleUserInput(input);
    });

    gateway.onPermissionResponse(async (response) => {
      await this.handlePermissionResponse(response);
    });
  }

  private async handleUserInput(input: UserInput): Promise<void> {
    const project = this.state.getProject(input.projectId);
    if (!project) {
      throw new Error(`Unknown project: ${input.projectId}`);
    }

    // Run through sidecar if configured
    let processedInput = input.content;
    if (this.sidecar) {
      const context: InterceptorContext = {
        projectId: input.projectId,
        sessionId: project.tmuxSession,
        conversationHistory: await this.state.getConversationHistory(input.projectId),
        controlPlane: this,
      };

      const result = await this.sidecar.processInput(input.content, context);

      switch (result.action) {
        case 'transform':
          processedInput = result.transformedInput!;
          break;
        case 'block':
          await this.sendToGateway(input.projectId, {
            type: 'final',
            projectId: input.projectId,
            content: result.response!,
          });
          return;
        case 'execute':
          await this.executeSideEffects(result.sideEffects ?? []);
          if (result.response) {
            await this.sendToGateway(input.projectId, {
              type: 'final',
              projectId: input.projectId,
              content: result.response,
            });
          }
          return;
      }
    }

    // Ensure session exists
    await this.sessions.ensureSession(project);

    // Send to Claude via tmux
    await this.sessions.sendMessage(project.tmuxSession, processedInput);

    // Emit event
    this.eventBus.emit('user_input', {
      projectId: input.projectId,
      content: processedInput,
      timestamp: new Date(),
    });
  }

  private async sendToGateway(
    projectId: string,
    output: GatewayOutput
  ): Promise<void> {
    const gateway = this.gateways.getForProject(projectId);
    if (!gateway) {
      console.error(`No gateway found for project: ${projectId}`);
      return;
    }

    switch (output.type) {
      case 'progress':
        await gateway.sendProgress(projectId, output);
        break;
      case 'final':
        await gateway.sendFinal(projectId, output);
        break;
      case 'permission_request':
        await gateway.requestPermission(output.metadata as PermissionRequest);
        break;
    }
  }

  private setupEventHandlers(): void {
    // Hook events → Gateway updates
    this.eventBus.on('hook:pre_tool_use', async (event) => {
      await this.sendToGateway(event.projectId, {
        type: 'progress',
        projectId: event.projectId,
        content: `Starting: ${event.payload.toolName}`,
        metadata: event.payload,
      });
    });

    this.eventBus.on('hook:post_tool_use', async (event) => {
      await this.sendToGateway(event.projectId, {
        type: 'progress',
        projectId: event.projectId,
        content: `Completed: ${event.payload.toolName}`,
        metadata: event.payload,
      });
    });

    this.eventBus.on('hook:stop', async (event) => {
      await this.sendToGateway(event.projectId, {
        type: 'final',
        projectId: event.projectId,
        content: event.payload.response,
      });
    });
  }

  private async executeSideEffects(effects: SideEffect[]): Promise<void> {
    for (const effect of effects) {
      switch (effect.type) {
        case 'restart_session':
          const { projectId } = effect.payload as { projectId: string };
          const project = this.state.getProject(projectId);
          if (project) {
            await this.sessions.killSession(project.tmuxSession);
            await this.sessions.createSession(project);
          }
          break;
        // Handle other side effects...
      }
    }
  }
}

// packages/control-plane/event-bus.ts

export class EventBus {
  private handlers: Map<string, Set<(event: unknown) => void>> = new Map();

  on(event: string, handler: (event: unknown) => void): () => void {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)!.add(handler);

    return () => {
      this.handlers.get(event)?.delete(handler);
    };
  }

  emit(event: string, data: unknown): void {
    const handlers = this.handlers.get(event);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(data);
        } catch (error) {
          console.error(`Error in event handler for ${event}:`, error);
        }
      }
    }
  }
}
```

---

## Data Flow

### User Message Flow (with Sidecar)

```
User types in Discord/Slack/Terminal
           │
           ▼
┌─────────────────────────┐
│    Gateway (Discord)    │
│  Creates UserInput obj  │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│      Orchestrator       │
│  handleUserInput()      │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│    Sidecar Agent        │
│  processInput()         │
│                         │
│  Check OOB commands:    │
│  - "expand: X" → expand │
│  - "/restart" → restart │
│  - "/summary" → block   │
│                         │
│  Run interceptors       │
└───────────┬─────────────┘
            │
    ┌───────┴───────┐
    │               │
passthrough    transform/block/execute
    │               │
    ▼               ▼
┌─────────────┐  ┌─────────────────┐
│ Send to     │  │ Send response   │
│ tmux/Claude │  │ to Gateway      │
└─────────────┘  └─────────────────┘
```

### Hook Event Flow (with Observability)

```
Claude Code triggers hook
           │
           ▼
┌─────────────────────────┐
│    @rex/hooks CLI       │
│  Receives stdin JSON    │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│   @rex/hooks-core       │
│   HookProcessor         │
│                         │
│  1. Log to EventLedger  │
│  2. Start trace span    │
│  3. Run middleware      │
│  4. Log result          │
│  5. End span            │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│   POST /event           │
│   to control-plane      │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│    HookEventRouter      │
│  Routes to handlers     │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│      EventBus           │
│  Notifies subscribers   │
└───────────┬─────────────┘
            │
            ▼
┌─────────────────────────┐
│    Gateway Update       │
│  Progress/Permission    │
└─────────────────────────┘
```

---

## Migration Plan

### Phase 1: Extract Hooks Core (Low Risk)
1. Create `@rex/hooks-core` package
2. Implement `HookProcessor`, `EventLedger`, `Observability`
3. Refactor `@rex/hooks` to use hooks-core
4. Add middleware pipeline
5. **Deliverable**: Enhanced hooks with observability

### Phase 2: Extract Gateway Interface (Medium Risk)
1. Create `@rex/gateway-core` with abstract interface
2. Create `@rex/gateway-discord` from existing bot code
3. Keep `@rex/bot` as thin wrapper for backwards compatibility
4. **Deliverable**: Discord gateway working through new interface

### Phase 3: Extract Control Plane (Medium Risk)
1. Create `@rex/control-plane` with Orchestrator
2. Move session management, state management from bot
3. Implement EventBus for internal pub/sub
4. Wire gateways through Orchestrator
5. **Deliverable**: Decoupled control plane

### Phase 4: Add Sidecar (New Feature)
1. Create `@rex/sidecar` package
2. Implement SidecarAgent using pi-agent
3. Create initial interceptors (expand, summarize, restart)
4. Integrate with Orchestrator
5. **Deliverable**: OOB command processing

### Phase 5: Additional Gateways (Optional)
1. `@rex/gateway-terminal` for local CLI usage
2. `@rex/gateway-slack` for Slack integration
3. `@rex/gateway-api` for programmatic access

---

## Configuration

### Environment Variables (Extended)

```bash
# Existing
DISCORD_TOKEN=xxx
DISCORD_GUILD_ID=xxx
REX_STATE_DIR=./state
REX_BOT_PORT=7420

# New: Control Plane
REX_CONTROL_PLANE_PORT=7421
REX_EVENT_BUS_TYPE=local  # or 'redis' for distributed

# New: Sidecar
REX_SIDECAR_ENABLED=true
REX_SIDECAR_PI_AGENT_PATH=~/tools/pi-mono/packages/pi-agent

# New: Observability
REX_OBSERVABILITY_ENABLED=true
REX_LEDGER_PATH=./state/ledger.jsonl
REX_LOG_LEVEL=info
REX_METRICS_ENABLED=false
```

### Project Config (Extended)

```json
{
  "projectId": "rex",
  "channelId": "123456789",
  "projectPath": "/Users/lherron/projects/rex",
  "tmuxSession": "rex-rex",
  "createdAt": "2024-01-01T00:00:00Z",
  "gateway": "discord",
  "sidecar": {
    "enabled": true,
    "interceptors": ["expand", "summarize", "session-control"]
  }
}
```

---

## Benefits

1. **Pluggable UIs**: Add Slack, terminal, or API access without touching control plane
2. **Agentic Processing**: Sidecar can intelligently transform, expand, or intercept messages
3. **Full Observability**: Every hook event logged, traced, and measurable
4. **Testability**: Each component can be tested in isolation
5. **Scalability**: Control plane can run separately from gateways
6. **Debuggability**: EventLedger provides complete audit trail

---

## Open Questions

1. **Distributed EventBus**: Should we use Redis pub/sub for multi-instance support?
2. **Sidecar Model**: Which LLM should the sidecar use? (Local vs API)
3. **Gateway Discovery**: How do gateways register with control plane at startup?
4. **State Sync**: How to handle state across gateway restarts?
5. **Permission Timeout**: Should sidecar have different timeout from user?

---

## Next Steps

1. Review and approve architecture
2. Create migration plan timeline
3. Start with Phase 1 (hooks-core) as lowest risk
4. Iterate based on learnings

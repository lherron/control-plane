# Pi-Mono Architecture Overview

This document describes the layered architecture and separation of concerns between the core packages in the pi-mono monorepo.

## Package Hierarchy

```
┌─────────────────────────────────────────────────────────────┐
│                    pi-coding-agent                          │
│         (Application Layer - User-facing CLI)               │
├─────────────────────────────────────────────────────────────┤
│                     pi-agent-core                           │
│         (Transport & State Layer - Agent Runtime)           │
├─────────────────────────────────────────────────────────────┤
│                        pi-ai                                │
│         (Foundation Layer - LLM Abstraction)                │
└─────────────────────────────────────────────────────────────┘
```

Each package builds on the one below without knowledge of the layers above, enabling clean separation and reusability.

---

## @mariozechner/pi-ai (Foundation Layer)

**Location:** `packages/ai`

**Purpose:** Unified interface for interacting with multiple LLM providers.

### Key Responsibilities

| Area | Description |
|------|-------------|
| **Provider Abstraction** | Implements 4 API interfaces: `anthropic-messages`, `google-generative-ai`, `openai-completions`, `openai-responses` |
| **Model Registry** | Type-safe model definitions with metadata (context windows, costs, vision/reasoning capabilities) |
| **Streaming** | Unified `stream()` and `complete()` functions with typed events (`text_delta`, `thinking_delta`, `toolcall_delta`) |
| **Agent Loop** | Low-level tool-calling loop with validation and multi-turn conversation support |
| **Tool Schemas** | Tool definitions via TypeBox schemas, validated with AJV and shared across providers |
| **Core Types** | `Message`, `Tool`, `Context`, `Model<TApi>`, `Usage`, `StopReason` |

### Key Files

- `src/stream.ts` - Unified streaming interface
- `src/models.ts` - Runtime model registry
- `src/models.generated.ts` - Auto-generated model definitions
- `src/agent/agent-loop.ts` - Basic agent execution loop
- `src/providers/` - Provider-specific implementations

### Exported API

```typescript
// Core streaming
export { stream, complete, streamSimple, completeSimple, setApiKey, getApiKey }

// Model registry
export { getModel, getModels, getProviders, calculateCost }

// Agent loop
export { agentLoop, agentLoopContinue }

// Types
export type { Model, Context, Tool, AgentTool, Message, AssistantMessage, ... }
```

### Dependencies

External provider SDKs (Anthropic, OpenAI, Google, Mistral, etc.) plus supporting libraries (TypeBox, AJV, etc.) - this is the foundation layer with no internal monorepo dependencies.

---

## @mariozechner/pi-agent-core (Transport & State Layer)

**Location:** `packages/agent`

**Purpose:** Higher-level agent runtime with transport abstraction, state management, and extended message types.

### Key Responsibilities

| Area | Description |
|------|-------------|
| **Transport Abstraction** | `ProviderTransport` (direct LLM calls) and `AppTransport` (proxied through server) |
| **Agent State** | Reactive `Agent` class managing messages, tools, streaming state, pending tool calls |
| **Extended Messages** | `AppMessage` with attachments, custom message type extension via declaration merging |
| **Event System** | Fine-grained lifecycle events for UI reactivity |
| **Message Transformation** | Converts app messages (with attachments) to LLM-compatible format |

### Key Files

- `src/agent.ts` - Main `Agent` class with reactive state
- `src/types.ts` - `AgentState`, `AppMessage`, `Attachment` types
- `src/transports/ProviderTransport.ts` - Direct provider calls
- `src/transports/AppTransport.ts` - Proxied calls through server

### Transport Interface

`pi-agent-core` defines a small `AgentTransport` interface: transports do not manage state; they execute turns and emit `pi-ai`-compatible `AgentEvent`s.

```typescript
interface AgentTransport {
  run(messages: Message[], userMessage: Message, config: AgentRunConfig, signal?: AbortSignal): AsyncIterable<AgentEvent>;
  continue(messages: Message[], config: AgentRunConfig, signal?: AbortSignal): AsyncIterable<AgentEvent>;
}
```

### Transport Notes

- **ProviderTransport**: Directly calls `pi-ai`’s `agentLoop()`/`agentLoopContinue()`. In the current implementation it expects the app to supply a provider API key via `getApiKey()`. It can also route requests through a CORS proxy (via `corsProxyUrl`) by rewriting the model’s `baseUrl` into a `?url=` forwarder format (compatible with `@mariozechner/pi-proxy`).
- **AppTransport**: Proxies streaming through an app server with user auth (`proxyUrl` + `getAuthToken()`). The server can emit a reduced SSE event format (`ProxyAssistantMessageEvent`) and the client reconstructs partial messages while streaming.

### Agent State

```typescript
interface AgentState {
  systemPrompt: string;
  model: Model<any>;
  thinkingLevel: ThinkingLevel;
  tools: AgentTool<any>[];
  messages: AppMessage[];      // LLM messages + attachments + custom types
  isStreaming: boolean;
  streamMessage: Message | null;
  pendingToolCalls: Set<string>;
  error?: string;
}
```

### Event Types

- `agent_start` / `agent_end`
- `turn_start` / `turn_end`
- `message_start` / `message_update` / `message_end`
- `tool_execution_start` / `tool_execution_end`

### Exported API

```typescript
// Core Agent
export { Agent, type AgentOptions }

// Transports
export { ProviderTransport, AppTransport }

// Types
export type { AgentState, AgentEvent, AppMessage, Attachment, ThinkingLevel }
```

### Dependencies

- `@mariozechner/pi-ai` - Uses `getModel` and the `agentLoop`/streaming stack, plus core types
- `@mariozechner/pi-tui` - Present as a dependency (not currently imported in `packages/agent/src`)

---

## @mariozechner/pi-coding-agent (Application Layer)

**Location:** `packages/coding-agent`

**Purpose:** Complete coding agent CLI application with session management, compaction, hooks, skills, and specialized coding tools.

### Key Responsibilities

| Area | Description |
|------|-------------|
| **Session Management** | JSONL persistence, branching, export to HTML |
| **Context Compaction** | Automatic summarization on context overflow |
| **Coding Tools** | `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` |
| **Hook System** | Extensible lifecycle hooks for intercepting operations |
| **Skills System** | On-demand instruction loading |
| **Slash Commands** | Reusable prompts from files |
| **System Prompt** | Assembly from AGENTS.md, tools, skills |
| **UI Modes** | Interactive TUI, print mode, headless RPC mode |

### Key Files

- `src/core/agent-session.ts` - `AgentSession` wrapping `Agent` with persistence
- `src/core/session-manager.ts` - JSONL session storage
- `src/core/compaction.ts` - Context window management
- `src/core/tools/` - Coding tool implementations
- `src/core/hooks/` - Hook system
- `src/core/skills.ts` - Skills loading
- `src/core/slash-commands.ts` - Command expansion
- `src/core/system-prompt.ts` - Prompt assembly
- `src/modes/` - Interactive, print, and RPC modes

### Coding Tools

| Tool | Purpose |
|------|---------|
| `readTool` | Read files (text and images) |
| `writeTool` | Create/overwrite files |
| `editTool` | Exact text replacement |
| `bashTool` | Command execution |
| `grepTool` | Content search |
| `findTool` | File search by glob |
| `lsTool` | Directory listing |

### Exported API

```typescript
// Core session management
export { AgentSession, SessionManager, SettingsManager }

// Compaction
export { compact, shouldCompact, calculateContextTokens }

// Hook types (for .pi/hooks/*.ts files)
export type { HookAPI, HookEvent, HookEventContext }

// Tools
export { codingTools, readTool, bashTool, editTool, writeTool }

// Main entry point
export { main }
```

### Dependencies

- `@mariozechner/pi-agent-core` - Uses `Agent`, `ProviderTransport`, types
- `@mariozechner/pi-ai` - Uses `complete`, `isContextOverflow`, types
- `@mariozechner/pi-tui` - Interactive mode UI components and rendering

---

## Interoperation

### Message Flow (User Input to LLM Response)

```
1. Interactive Mode (coding-agent)
   └─► Receives user input

2. AgentSession (coding-agent)
   └─► Preprocesses: slash commands, skills, hooks

3. Agent.prompt() (pi-agent-core)
   └─► Builds UserMessageWithAttachments, manages queue

4. ProviderTransport (pi-agent-core)
   └─► Calls agentLoop(); app → LLM message transformation happens in Agent via messageTransformer

5. agentLoop() (pi-ai)
   └─► Streams from provider, validates tool calls

6. Events bubble up through each layer for UI updates
```

### Queued Messages (Mid-Response Input)

While a response is streaming, higher layers can queue additional user messages. `pi-agent-core` stores queued items as `{ original, llm }` pairs (where `llm` is the message-transformed representation) and exposes them to the transport via `getQueuedMessages`. The `pi-ai` agent loop injects queued messages into the context before the next assistant response and emits `message_start`/`message_end` for the original messages so UIs can render them immediately.

### Tool Execution Flow

```
LLM returns tool call
    │
    ▼
pi-ai validates arguments (TypeBox schema)
    │
    ▼
pi-agent-core emits tool_execution_start
    │
    ▼
pi-coding-agent hook intercepts (optional)
    │
    ▼
Tool execute() function runs (e.g., bashTool)
    │
    ▼
pi-coding-agent hook can modify result
    │
    ▼
ToolResultMessage sent back to LLM
```

---

## Related Packages in the Monorepo

The “core stack” above is intentionally small. These additional packages typically sit alongside it at the application layer:

| Package | Role in the ecosystem | Primary dependency link |
|---------|------------------------|--------------------------|
| **@mariozechner/pi-tui** (`packages/tui`) | Terminal UI framework used by `pi-coding-agent` (also a dependency of `pi-web-ui`) | UI layer, not tied to provider logic |
| **@mariozechner/pi-web-ui** (`packages/web-ui`) | Web components for chat UIs; uses `pi-ai` directly and provides browser-focused storage + transports | `pi-ai` (LLM foundation) |
| **@mariozechner/pi-proxy** (`packages/proxy`) | CORS/auth proxy to make provider APIs reachable from browsers | Complements `pi-ai` / transports |
| **@mariozechner/pi-mom** (`packages/mom`) | Slack bot that delegates work to `pi-coding-agent` | Builds on `pi-coding-agent` / `pi-agent-core` |
| **@mariozechner/pi** (`packages/pods`) | CLI for managing vLLM deployments on GPU pods (includes a `pi agent` subcommand stub) | Separate product; adjacent to the agent stack |

---

## Summary

| Aspect | pi-ai | pi-agent-core | pi-coding-agent |
|--------|-------|---------------|-----------------|
| **Abstraction Level** | LLM APIs | Agent runtime | Application |
| **Primary Concern** | Provider communication | State & transport | User experience |
| **Message Types** | LLM messages only | + attachments | + bash output |
| **Tools** | Example tools | None (uses pi-ai) | Coding tools |
| **Persistence** | None | None | Session files (JSONL) |
| **Configuration** | API keys | Queue modes | Settings, models.json, AGENTS.md |
| **Extensibility** | Custom models | Custom transports | Hooks, skills, slash commands |

### Design Principles

1. **Layered Architecture** - Each package builds on the one below without knowing about layers above
2. **Transport Abstraction** - Separates "calling the LLM" from "managing state"
3. **Event-Driven** - All packages use event streams for reactivity
4. **Type Safety** - Extensive TypeScript generics (`Model<TApi>`, `AgentTool<TSchema>`)
5. **Extensibility** - Each layer provides extension points appropriate to its abstraction level

### Standalone Usage

- **pi-ai** can be used standalone for building custom LLM applications
- **pi-agent-core** can be used for building custom agents; `pi-web-ui` takes a parallel approach with a browser-focused agent built directly on `pi-ai`
- **pi-coding-agent** is the complete, batteries-included CLI product

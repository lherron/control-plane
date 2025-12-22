# Plan: Upgrade session-pi to new Pi TypeScript SDK

## Overview

The pi-coding-agent SDK has been refactored. The main entry point is now `createAgentSession()` instead of manually constructing `Agent` + `AgentSession`. The `cwd` parameter has moved from `AgentSession` constructor to `createAgentSession()` options.

## Current Architecture (to be replaced)

```typescript
// Manual construction in pi-session.ts:69-193
const agent = new piAgentCore.Agent({ initialState, transport, ... });
this.agentSession = new piCodingAgent.AgentSession({
  agent,
  sessionManager,
  settingsManager,
  customTools,
  cwd: this.config.cwd,
});
```

## New SDK API

```typescript
import { createAgentSession, findModel, codingTools } from "@mariozechner/pi-coding-agent";

const { session } = await createAgentSession({
  cwd: process.cwd(),           // ← cwd is here now
  agentDir: "/custom/agent",    // optional

  model,
  thinkingLevel: "off",
  getApiKey,

  systemPrompt: "You are a minimal assistant. Be concise.",

  tools: [readTool, bashTool],
  customTools: [{ tool: statusTool }],

  sessionManager: SessionManager.inMemory(),  // optional
});

session.subscribe((event) => { ... });
await session.prompt("...");
```

## CreateAgentSessionOptions Interface

From SDK source (`sdk.ts:73-116`):

```typescript
export interface CreateAgentSessionOptions {
  cwd?: string;                    // Working directory (default: process.cwd())
  agentDir?: string;               // Global config dir (default: ~/.pi/agent)

  model?: Model<any>;              // Model to use
  thinkingLevel?: ThinkingLevel;   // off, low, medium, high
  scopedModels?: Array<{...}>;     // Models for cycling

  getApiKey?: (model) => Promise<string | undefined>;

  systemPrompt?: string | ((defaultPrompt: string) => string);

  tools?: Tool[];                  // Built-in tools (default: codingTools)
  customTools?: Array<{...}>;      // Custom tools (replaces discovery)
  additionalCustomToolPaths?: string[];  // Merge with discovery

  hooks?: Array<{...}>;            // Hooks (replaces discovery)
  additionalHookPaths?: string[];  // Merge with discovery

  skills?: Skill[];
  contextFiles?: Array<{...}>;
  slashCommands?: FileSlashCommand[];

  sessionManager?: SessionManager;
  settingsManager?: SettingsManager;
}
```

## Changes Required

### 1. `pi-session.ts` - Session Creation (Major Simplification)

Replace manual `Agent` + `AgentSession` construction with `createAgentSession()`:

```typescript
// OLD (lines 74-193) - ~120 lines of manual setup
const agent = new piAgentCore.Agent({ initialState, transport, ... });
this.agentSession = new piCodingAgent.AgentSession({ agent, cwd, ... });

// NEW - ~30 lines
const { session } = await createAgentSession({
  cwd: this.config.cwd,
  model: findModel(this.config.provider, this.config.model),
  thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
  getApiKey: defaultGetApiKey(),
  additionalCustomToolPaths: this.config.additionalTools,
  sessionManager: this.config.persistSessions
    ? SessionManager.create(this.config.cwd, agentDir)
    : SessionManager.inMemory(),
});
this.agentSession = session;
```

### 2. Imports Update

```typescript
// OLD
import type { Agent } from '@mariozechner/pi-agent-core';
// + dynamic imports for piAgentCore and piCodingAgent

// NEW
import {
  createAgentSession,
  findModel,
  defaultGetApiKey,
  SessionManager,
  type AgentSession,
} from '@mariozechner/pi-coding-agent';
```

### 3. Remove Manual Setup Code

Delete these sections from `start()`:
- Lines 84-103: Manual model discovery/filtering → use `findModel()`
- Lines 113-128: Manual SessionManager/SettingsManager creation → use options
- Lines 134-184: Manual Agent construction with transport → handled by SDK
- Lines 152-172: Manual custom tool discovery → use `additionalCustomToolPaths`

### 4. Session Persistence

```typescript
// OLD
const sessionManager = new piCodingAgent.SessionManager(continueSession, customSessionPath);

// NEW - Use factory methods
sessionManager: this.config.persistSessions
  ? SessionManager.create(this.config.cwd, agentDir)  // File-based
  : SessionManager.inMemory(),                         // In-memory
```

### 5. Event Subscription - No Changes

The event subscription pattern remains the same:
```typescript
this.unsubscribe = session.subscribe((event) => { ... });
```

### 6. `event-adapter.ts` - Verify Event Types

Event types should be compatible. Consider importing from SDK if exported:
```typescript
// If SDK exports types
import type { AgentSessionEvent } from '@mariozechner/pi-coding-agent';
```

### 7. `pi-backend.ts` - No Changes Expected

Backend orchestration remains the same.

## Migration Steps

1. Update imports to use SDK exports
2. Replace `start()` method body with `createAgentSession()` call
3. Remove unused imports (`Agent`, `ProviderTransport`, etc.)
4. Update `PiSessionConfig` if needed (likely no changes)
5. Build and test

## Testing Plan

1. `npm run build` - verify compilation
2. Start Rex with pi backend
3. Send prompt via Discord
4. Verify: session starts, events stream, tools work in correct cwd

# Implementation Plan: Claude Agent SDK Integration (Phases 0-2)

This plan details integrating the Anthropic Claude Agent SDK as an alternative session backend for Rex.

## SDK Reference

**Package**: `@anthropic-ai/claude-agent-sdk` (version ^0.1.28+)

**Core API**:
```typescript
import { query } from "@anthropic-ai/claude-agent-sdk";

// Prompt can be string or AsyncIterable for multi-turn
const result = query({
  prompt: asyncIterableOfMessages, // or string for single turn
  options: {
    maxTurns: 100,
    model: "opus" | "sonnet" | "haiku",
    allowedTools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
    systemPrompt: "...",
    permissionMode: "default" | "acceptEdits" | "bypassPermissions",
    canUseTool: async (toolName, input, { signal }) => { /* custom permission */ },
    hooks: { /* hook handlers */ },
    cwd: "/path/to/project",
  }
});

// Iterate over messages
for await (const message of result) {
  // message.type: 'system' | 'assistant' | 'user' | 'result'
}
```

**AsyncIterable prompt format** (for multi-turn):
```typescript
type UserMessage = {
  type: "user";
  message: { role: "user"; content: string };
};
```

**Reference implementation**: `~/tools/claude-agent-sdk-demos/simple-chatapp/server/ai-client.ts`

---

## Phase 0: Architecture Groundwork

### Step 0.1: Type Updates
**File**: `packages/shared/src/types.ts`

Add discriminated union for backend configuration:
```typescript
export type SessionBackendKind = 'tmux-claude' | 'agents-sdk' | 'mock';

export type SessionBackendConfig =
  | { kind: 'tmux-claude'; tmuxSession: string; claudeCmd?: string[] }
  | { kind: 'agents-sdk'; model?: 'haiku' | 'sonnet' | 'opus' | 'inherit'; allowedTools?: string[]; cwdMode?: 'project_root' | 'rex_state_dir'; }
  | { kind: 'mock' };
```

Update ProjectConfig (backward-compatible):
```typescript
export interface ProjectConfig {
  projectId: ProjectId;
  rootDir: string;
  createdAt: number;
  permissionPolicy?: PermissionPolicy;
  tmuxSession?: string;          // DEPRECATED: kept for backward compat
  sessionBackend?: SessionBackendConfig;  // NEW
}
```

Update SessionStatus:
```typescript
export interface SessionStatus {
  projectId: ProjectId;
  healthy: boolean;
  backendKind: SessionBackendKind;  // NEW
  tmuxSession?: string;
  pid?: number;                     // NEW: agents-sdk
  sdkSessionId?: string;            // NEW: agents-sdk
  lastSeenAt?: number;
}
```

### Step 0.2: HookEventBus
**New file**: `packages/control-plane/src/hook-event-bus.ts`

Unifies hook event handling for both HTTP (tmux) and in-process (agents-sdk) paths:
- `emitHook(projectId, hook)` - non-blocking events (progress, completion)
- `requestPermission(projectId, hook)` - blocking permission requests

Delegates to:
- Ledger (logging)
- SessionObserver (session tracking)
- RunManager.onHookEvent() (UI updates)
- PermissionManager.requestDecision() (permissions)

**Modify**: `packages/control-plane/src/hooks-router.ts`
- Refactor to use HookEventBus instead of direct calls

### Step 0.3: SessionBackendRouter
**New file**: `packages/control-plane/src/session-backend-router.ts`

Routes SessionBackend calls per-project based on `project.sessionBackend.kind`:
- Implements SessionBackend interface
- Lazily creates backend instances
- Routing logic:
  1. If `sessionBackend` exists, use its `kind`
  2. Else if `tmuxSession` exists, use `tmux-claude`
  3. Else default to `tmux-claude`

**Modify**: `packages/control-plane/src/index.ts`
- Replace direct TmuxClaudeBackend with SessionBackendRouter
- Pass backend factories for each kind

### Step 0.4: Protocol/CLI Updates
- Update protocol schemas for new ProjectConfig shape
- Add `--backend` flag to CLI project commands
- Update admin-router to handle sessionBackend in project upsert

---

## Phase 1: Agents-SDK Backend with Parity

### New Package Structure
```
packages/session-agents-sdk/
  package.json
  tsconfig.json
  src/
    index.ts                    # Public exports
    agents-sdk-backend.ts       # SessionBackend implementation
    agent-session.ts            # Per-project SDK session management
    hooks-bridge.ts             # Maps SDK hooks -> HookEventBus
    prompt-queue.ts             # AsyncIterable prompt queue for SDK
```

### Step 1.1: Package Setup
- Create package structure
- Add dependencies: `@anthropic-ai/claude-agent-sdk`, `@rex/shared`
- Add to root tsconfig.json references
- Add to control-plane dependencies

### Step 1.2: PromptQueue (`prompt-queue.ts`)
AsyncIterable queue for SDK prompts:
- `push(prompt)` - add prompt to queue
- `iterate()` - async generator yielding prompts
- `close()` - signal completion

### Step 1.3: HooksBridge (`hooks-bridge.ts`)
Maps SDK events to Rex hook format using two mechanisms:

**Progress hooks** (for UI updates):
```typescript
hooks: {
  'PreToolUse': [{ hooks: [preToolUseCallback] }],
  'PostToolUse': [{ hooks: [postToolUseCallback] }],
  'Notification': [{ hooks: [notificationCallback] }],
}
```

**Permission handling** via `canUseTool` callback:
```typescript
canUseTool: async (toolName, input, { signal }) => {
  // Check alwaysAllowTools policy first
  // If not auto-allowed, call HookEventBus.requestPermission()
  // Return { behavior: 'allow', updatedInput } or { behavior: 'deny', message }
}
```

This separates progress events (fire-and-forget) from permission decisions (blocking).

### Step 1.4: AgentSession (`agent-session.ts`)
Per-project SDK session management:
- Starts SDK query loop with AsyncIterable prompts
- Manages session lifecycle (start/stop)
- Resolves config: cwd, model, allowedTools
- Emits completion hook on SDK result

### Step 1.5: AgentsSdkBackend (`agents-sdk-backend.ts`)
Implements SessionBackend interface:
- `ensureStarted()` - create/reuse AgentSession
- `restart()` - stop and recreate session
- `status()` - return session health/metadata
- `sendUserPrompt()` - push to session's prompt queue

### Step 1.6: Integration
- Wire AgentsSdkBackend into SessionBackendRouter
- Add env vars: `REX_AGENT_SDK_MODEL`, `REX_AGENT_SDK_ALLOWED_TOOLS`

---

## Phase 2: Remove rex-hook Dependency for Agents-SDK

### Step 2.1: Settings Isolation
- Agents-sdk backend runs without `.claude/settings.json` hooks
- Add validation/warning if agents-sdk project has shell hooks configured
- Document that agents-sdk projects should not have rex-hook configured

### Step 2.2: CLI switch-backend Command
**Modify**: `packages/cli/src/index.ts`

Add `rex project switch-backend <projectId> <backend>`:
- Validates backend kind
- Builds appropriate sessionBackend config
- Updates project via API
- Warns about hook configuration conflicts
- Optional `--remove-hooks` flag to clean up .claude/settings.json

### Step 2.3: Documentation & Testing
- Update AGENTS_SDK.md with implementation details
- Integration tests for agents-sdk backend
- Document migration path for existing projects

---

## Key Integration Points

### Run Lifecycle Mapping
```
RunManager.startRun() -> session.sendUserPrompt()
                              |
                              v
                        AgentSession.pushPrompt()
                              |
                              v
                        SDK processes prompt
                              |
                              v
                        SDK hooks fire
                              |
                              v
                        HooksBridge -> HookEventBus -> RunManager.onHookEvent()
                              |
                              v
                        SDK result -> Stop hook -> completeRun()
```

### Permission Flow (agents-sdk path)
```
SDK calls canUseTool(toolName, input)
         |
         v
HooksBridge checks alwaysAllowTools policy
         |
    [auto-allowed?]
     /          \
   yes           no
    |             |
    v             v
 return        HookEventBus.requestPermission()
 allow                    |
                          v
               PermissionManager.requestDecision()
                          |
                          v
               Renders approve/deny UI to gateway
                          |
                          v
               User clicks approve/deny
                          |
                          v
               Return { behavior: 'allow'|'deny' } to SDK
```

---

## Critical Files to Modify

| File | Changes |
|------|---------|
| `packages/shared/src/types.ts` | Add SessionBackendConfig, update ProjectConfig, SessionStatus |
| `packages/control-plane/src/index.ts` | Use SessionBackendRouter, create HookEventBus |
| `packages/control-plane/src/hooks-router.ts` | Refactor to use HookEventBus |
| `packages/control-plane/src/hook-event-bus.ts` | **NEW** |
| `packages/control-plane/src/session-backend-router.ts` | **NEW** |
| `packages/session-agents-sdk/*` | **NEW PACKAGE** |
| `packages/cli/src/index.ts` | Add --backend flag, switch-backend command |

---

## Backward Compatibility

- Existing projects with `tmuxSession` continue to work unchanged
- `tmuxSession` field kept but deprecated
- Router defaults to `tmux-claude` if no `sessionBackend` specified
- No changes to gateway protocol or RenderFrame contract

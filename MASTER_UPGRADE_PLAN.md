# Master Upgrade - Implementation Plan

This document contains full implementation context for the Master router upgrade. Use this to continue work in a new session.

**Related docs:**
- `MASTER_UPGRADE.md` - Specification (updated with refined decisions)
- `packages/sidecar/` - Current Master/Blaster implementation
- `packages/control-plane/src/input-router.ts` - Current routing logic

## Executive Summary

We're upgrading Master from a "sidecar responder" to a "universal router" - every non-command message flows through Master, who decides whether to respond directly or escalate to Blaster.

**Key decisions made:**
1. Slash commands (`/status`, `/help`, `/restart`) bypass Master (fast-path templates)
2. Master holds messages while Blaster is running, batch-processes on completion
3. Master passes conversation transcript to Blaster when relevant (~10% of cases)
4. Session history handled by pi-session; compaction uses pi's built-in mechanism
5. Failure recovery: retry once via stop hook, then tell user
6. ~90% of messages will passthrough to Blaster; Master handles conversations + queue management

## Current Architecture

```
packages/
├── sidecar/
│   ├── src/
│   │   ├── triage.ts              # HybridTriageService - pattern matching
│   │   ├── responder.ts           # BasicSidecarResponder - template responses
│   │   └── master/
│   │       ├── master-pi-responder.ts   # MasterPiResponder - LLM-based
│   │       ├── master-session.ts        # MasterSession - pi-session wrapper
│   │       ├── system-prompt.ts         # Master's system prompt
│   │       └── tools/
│   │           ├── escalate.ts          # escalate_to_blaster tool
│   │           ├── blaster-status.ts    # get_blaster_status tool
│   │           ├── time.ts              # get_current_time tool
│   │           ├── control.ts           # cancel_run tool
│   │           ├── project-info.ts      # get_project_info tool
│   │           └── preferences.ts       # preference tools
│   │
├── control-plane/
│   ├── src/
│   │   ├── input-router.ts        # Routes input to triage/responder
│   │   ├── run-manager.ts         # Manages Blaster run queue
│   │   ├── preference-store.ts    # User preferences (in-memory)
│   │   └── index.ts               # Wires everything together
```

### Current Flow

```
Input → InputRouter → HybridTriageService (patterns)
                           │
                           ├── [handler: sidecar] → Responder → User
                           │                           │
                           │                      (may escalate via tool)
                           │                           │
                           │                           └──► RunManager.enqueue()
                           │
                           └── [handler: agent] → RunManager.enqueue() → Blaster → User
```

### Key Files to Modify

| File | Changes |
|------|---------|
| `input-router.ts` | Add hold logic, batch processing, command bypass |
| `master-session.ts` | Replace `escalate_to_blaster` with `make_decision`, add stop hook retry |
| `system-prompt.ts` | Update for new decision framework |
| `triage.ts` | Simplify to command-only pattern matching |
| `responder.ts` | May be removed or simplified |
| `run-manager.ts` | Add `onRunCompleted` callback for held message processing |

## Implementation Plan

### Phase 1: Core Router

**Goal:** Master makes all routing decisions for non-command messages.

#### 1.1 Command Bypass

Keep fast-path for slash commands:

```typescript
// input-router.ts
const COMMAND_PATTERNS = [
  /^\/status\b/i,
  /^\/help\b/i,
  /^\/restart\b/i,
  /^\/info\b/i,
  /^\/clear(?:-session)?\b/i,
];

async routeInput(gatewayId: string, input: NormalizedInput): Promise<void> {
  if (this.isSlashCommand(input.content)) {
    return this.handleCommand(gatewayId, input);
  }
  // ... route through Master
}

private isSlashCommand(content: string): boolean {
  return COMMAND_PATTERNS.some(p => p.test(content.trim()));
}
```

#### 1.2 make_decision Tool

Replace `escalate_to_blaster` with structured decision tool:

```typescript
// master/tools/decision.ts
import { Tool } from '@anthropic-ai/sdk';

export interface MasterDecision {
  action: 'respond' | 'escalate' | 'mixed';
  message: string;
  escalation?: {
    prompt: string;
    conversationContext?: string;
  };
  handledIndices?: number[];
}

export const makeDecisionTool: Tool = {
  name: 'make_decision',
  description: `You MUST call this tool to complete every request.

'respond' - Handle directly (greetings, status, time, general chat)
'escalate' - Send to Blaster (code, files, project work)
'mixed' - For batch: handle some directly, escalate others

When in doubt, escalate.`,

  input_schema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['respond', 'escalate', 'mixed'],
        description: 'What to do with this request'
      },
      message: {
        type: 'string',
        description: 'Message to show the user'
      },
      blaster_prompt: {
        type: 'string',
        description: 'For escalate/mixed: the task for Blaster'
      },
      conversation_context: {
        type: 'string',
        description: 'For escalate/mixed: relevant context from conversation'
      },
      handled_indices: {
        type: 'array',
        items: { type: 'number' },
        description: 'For mixed: which message indices you handled directly'
      }
    },
    required: ['action', 'message']
  }
};

export function parseDecision(toolInput: unknown): MasterDecision {
  const input = toolInput as Record<string, unknown>;
  return {
    action: input.action as MasterDecision['action'],
    message: input.message as string,
    escalation: input.blaster_prompt ? {
      prompt: input.blaster_prompt as string,
      conversationContext: input.conversation_context as string | undefined
    } : undefined,
    handledIndices: input.handled_indices as number[] | undefined
  };
}
```

#### 1.3 MasterSession Changes

```typescript
// master/master-session.ts
class MasterSession {
  private pendingRequest?: {
    input: NormalizedInput;
    resolve: (d: MasterDecision) => void;
    reject: (e: Error) => void;
    retried: boolean;
  };

  async decide(input: NormalizedInput): Promise<MasterDecision> {
    return new Promise((resolve, reject) => {
      this.pendingRequest = { input, resolve, reject, retried: false };

      // Send to pi-session
      this.session.prompt(input.content).catch(reject);
    });
  }

  // Called when make_decision tool is invoked
  private onMakeDecision(toolInput: unknown): string {
    if (!this.pendingRequest) {
      return 'Error: No pending request';
    }

    const decision = parseDecision(toolInput);
    this.pendingRequest.resolve(decision);
    this.pendingRequest = undefined;

    return 'Decision recorded';
  }

  // Stop hook - session ended without make_decision
  private onSessionStop(): void {
    if (!this.pendingRequest) return;

    if (!this.pendingRequest.retried) {
      // Retry once
      log.warn('master.retry', { reason: 'no_make_decision' });
      this.pendingRequest.retried = true;
      this.session.prompt(this.pendingRequest.input.content);
    } else {
      // Give up
      log.error('master.failed', { reason: 'retry_exhausted' });
      this.pendingRequest.resolve({
        action: 'respond',
        message: "I had trouble with that. Could you try again?"
      });
      this.pendingRequest = undefined;
    }
  }
}
```

#### 1.4 Updated System Prompt

```typescript
// master/system-prompt.ts
export const MASTER_SYSTEM_PROMPT = `You are Master, the intelligent front-door for Rex.

## Your Role
1. Handle simple requests directly (greetings, time, status, general chat)
2. Route project work to Blaster (code, files, debugging, builds)
3. Manage the work queue (what's running, cancel)

## Decision Rules

**RESPOND directly:**
- Greetings, casual conversation
- Time/date queries (use get_current_time)
- "What's running?" / status questions (use get_blaster_status)
- Preference questions (use preference tools)
- Cancellation requests (use cancel_run)

**ESCALATE to Blaster:**
- Anything involving code, files, or the project
- Debugging, investigation, fixing
- Running commands, builds, tests
- When in doubt, escalate

## Response Format

You MUST call the \`make_decision\` tool to complete every request. Never respond without it.

Examples:

User: "hey"
→ make_decision(action: "respond", message: "Hey! What can I do for you?")

User: "fix the bug in auth.ts"
→ make_decision(action: "escalate", message: "I'll have Blaster fix that.", blaster_prompt: "Fix the bug in auth.ts")

User: "what time is it?"
→ First call get_current_time, then make_decision(action: "respond", message: "It's 3:45 PM")
`;
```

#### 1.5 InputRouter - Single Message Flow

```typescript
// input-router.ts
class InputRouter {
  async routeInput(gatewayId: string, input: NormalizedInput): Promise<void> {
    // 1. Command fast-path
    if (this.isSlashCommand(input.content)) {
      return this.handleCommand(gatewayId, input);
    }

    // 2. Route through Master
    return this.routeThroughMaster(gatewayId, input);
  }

  private async routeThroughMaster(gatewayId: string, input: NormalizedInput): Promise<void> {
    try {
      const decision = await this.deps.master.decide(input);

      // Send Master's message to user
      this.sendSidecarResponse(gatewayId, {
        content: decision.message,
        persona: MASTER_PERSONA,
        projectId: input.projectId,
        ui: input.ui
      });

      // If escalating, enqueue for Blaster
      if (decision.action === 'escalate' || decision.action === 'mixed') {
        this.enqueueEscalation(input, decision);
      }

      // Log for observability
      this.deps.ledger?.record('master.decision', {
        projectId: input.projectId,
        action: decision.action,
        inputLength: input.content.length,
        hasEscalation: !!decision.escalation
      });

    } catch (error) {
      log.error('master.error', { error });
      this.sendSidecarResponse(gatewayId, {
        content: "I had trouble with that. Could you try again?",
        persona: MASTER_PERSONA,
        projectId: input.projectId,
        ui: input.ui
      });
    }
  }

  private enqueueEscalation(input: NormalizedInput, decision: MasterDecision): void {
    const prompt = decision.escalation?.prompt ?? input.content;
    const context = decision.escalation?.conversationContext;

    const blasterInput: NormalizedInput = {
      ...input,
      content: context ? `[Context: ${context}]\n\n${prompt}` : prompt,
      metadata: {
        ...input.metadata,
        escalatedFrom: 'master',
        originalPrompt: input.content
      }
    };

    this.deps.runs.enqueue(blasterInput);
  }
}
```

### Phase 2: Hold & Batch

**Goal:** When Blaster is busy, hold messages and batch-process on completion.

#### 2.1 Hold Logic

```typescript
// input-router.ts
interface HeldMessage {
  gatewayId: string;
  input: NormalizedInput;
  receivedAt: number;
}

class InputRouter {
  private heldByProject = new Map<ProjectId, HeldMessage[]>();

  async routeInput(gatewayId: string, input: NormalizedInput): Promise<void> {
    if (this.isSlashCommand(input.content)) {
      return this.handleCommand(gatewayId, input);
    }

    // Check if Blaster is busy
    const active = this.deps.runs.getActiveRun(input.projectId);
    if (active?.status === 'running') {
      return this.holdInput(gatewayId, input);
    }

    return this.routeThroughMaster(gatewayId, input);
  }

  private holdInput(gatewayId: string, input: NormalizedInput): void {
    const projectId = input.projectId;
    const held = this.heldByProject.get(projectId) ?? [];
    held.push({ gatewayId, input, receivedAt: Date.now() });
    this.heldByProject.set(projectId, held);

    // Acknowledge to user
    this.sendSidecarResponse(gatewayId, {
      content: "Blaster's working on something. I'll handle this when it's done.",
      persona: MASTER_PERSONA,
      projectId: input.projectId,
      ui: input.ui
    });

    log.info('input.held', { projectId, queueLength: held.length });
  }
}
```

#### 2.2 Batch Processing on Completion

```typescript
// input-router.ts
class InputRouter {
  // Called by RunManager when a run completes
  async onRunCompleted(projectId: ProjectId): Promise<void> {
    const held = this.heldByProject.get(projectId);
    if (!held?.length) return;

    // Clear the held queue
    this.heldByProject.delete(projectId);

    log.info('input.processing_held', { projectId, count: held.length });

    if (held.length === 1) {
      // Single message - normal flow
      await this.routeThroughMaster(held[0].gatewayId, held[0].input);
    } else {
      // Multiple messages - batch decision
      await this.routeBatchThroughMaster(held);
    }
  }

  private async routeBatchThroughMaster(held: HeldMessage[]): Promise<void> {
    // Build batch prompt
    const messages = held
      .map((h, i) => `${i + 1}. "${h.input.content}"`)
      .join('\n');

    const batchPrompt = `While Blaster was working, the user sent these messages:
${messages}

Decide how to handle them. You may combine related items into a single Blaster task, or handle some directly and escalate others.`;

    // Use first message as base
    const batchInput: NormalizedInput = {
      ...held[0].input,
      content: batchPrompt,
      metadata: {
        ...held[0].input.metadata,
        batchMode: 'true',
        batchSize: String(held.length)
      }
    };

    try {
      const decision = await this.deps.master.decide(batchInput);

      // Send combined response
      this.sendSidecarResponse(held[0].gatewayId, {
        content: decision.message,
        persona: MASTER_PERSONA,
        projectId: held[0].input.projectId,
        ui: held[0].input.ui
      });

      // If escalating, use combined prompt
      if (decision.action === 'escalate' || decision.action === 'mixed') {
        this.enqueueEscalation(held[0].input, decision);
      }

    } catch (error) {
      log.error('master.batch_error', { error, count: held.length });
      // On error, process messages individually
      for (const h of held) {
        await this.routeThroughMaster(h.gatewayId, h.input);
      }
    }
  }
}
```

#### 2.3 Wire Up RunManager Callback

```typescript
// run-manager.ts
class RunManager {
  private onRunCompletedCallback?: (projectId: ProjectId) => Promise<void>;

  setOnRunCompleted(callback: (projectId: ProjectId) => Promise<void>): void {
    this.onRunCompletedCallback = callback;
  }

  private async completeRun(projectId: ProjectId, runId: RunId, status: 'completed' | 'failed' | 'cancelled'): Promise<void> {
    // ... existing completion logic ...

    // Notify InputRouter to process held messages
    if (this.onRunCompletedCallback) {
      await this.onRunCompletedCallback(projectId);
    }
  }
}

// index.ts (wiring)
const inputRouter = new InputRouter({ /* ... */ });
runManager.setOnRunCompleted((projectId) => inputRouter.onRunCompleted(projectId));
```

### Phase 3: Polish

#### 3.1 /clear-session Command

```typescript
// Add to command handler
private async handleCommand(gatewayId: string, input: NormalizedInput): Promise<void> {
  const command = input.content.trim().toLowerCase();

  if (/^\/clear(?:-session)?$/i.test(command)) {
    await this.deps.master.reset(input.projectId);
    return this.sendSidecarResponse(gatewayId, {
      content: 'Master session cleared.',
      persona: MASTER_PERSONA,
      projectId: input.projectId,
      ui: input.ui
    });
  }

  // ... other commands
}
```

#### 3.2 Observability

```typescript
// Ledger events to add
interface MasterDecisionEvent {
  type: 'master.decision';
  projectId: string;
  action: 'respond' | 'escalate' | 'mixed';
  inputLength: number;
  hasEscalation: boolean;
  batchMode?: boolean;
  batchSize?: number;
  latencyMs: number;
}

interface MasterHoldEvent {
  type: 'master.hold';
  projectId: string;
  queueLength: number;
}

interface MasterBatchEvent {
  type: 'master.batch';
  projectId: string;
  batchSize: number;
  combinedEscalation: boolean;
}
```

## Testing Strategy

### Unit Tests

```typescript
// Test make_decision tool parsing
describe('parseDecision', () => {
  it('parses respond action', () => {
    const result = parseDecision({
      action: 'respond',
      message: 'Hello!'
    });
    expect(result.action).toBe('respond');
    expect(result.message).toBe('Hello!');
    expect(result.escalation).toBeUndefined();
  });

  it('parses escalate with context', () => {
    const result = parseDecision({
      action: 'escalate',
      message: "I'll have Blaster look at that.",
      blaster_prompt: 'Fix auth bug',
      conversation_context: 'User mentioned 401 errors'
    });
    expect(result.action).toBe('escalate');
    expect(result.escalation?.prompt).toBe('Fix auth bug');
    expect(result.escalation?.conversationContext).toBe('User mentioned 401 errors');
  });
});

// Test InputRouter command bypass
describe('InputRouter.isSlashCommand', () => {
  const router = new InputRouter({ /* mocks */ });

  it('recognizes /status', () => {
    expect(router.isSlashCommand('/status')).toBe(true);
    expect(router.isSlashCommand('/STATUS')).toBe(true);
    expect(router.isSlashCommand('/status foo')).toBe(true);
  });

  it('does not match non-commands', () => {
    expect(router.isSlashCommand('fix the bug')).toBe(false);
    expect(router.isSlashCommand('what is /status')).toBe(false);
  });
});
```

### Integration Tests

```typescript
// Test hold and batch flow
describe('Hold & Batch', () => {
  it('holds messages while Blaster is running', async () => {
    const router = createTestRouter();

    // Start a Blaster run
    await router.routeInput('gw1', { content: 'fix bug', projectId: 'p1' });

    // Send messages while busy
    await router.routeInput('gw1', { content: 'also tests', projectId: 'p1' });
    await router.routeInput('gw1', { content: 'and login', projectId: 'p1' });

    expect(router.heldCount('p1')).toBe(2);

    // Complete the run
    await router.onRunCompleted('p1');

    // Should have processed batch through Master
    expect(mockMaster.decide).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('also tests'),
        metadata: expect.objectContaining({ batchMode: 'true' })
      })
    );
  });
});
```

## Migration Checklist

### Before Starting
- [ ] Read `MASTER_UPGRADE.md` for full spec
- [ ] Review current `input-router.ts`, `master-session.ts`, `triage.ts`
- [ ] Ensure tests pass: `npm run test`

### Phase 1: Core Router
- [ ] Create `master/tools/decision.ts` with `make_decision` tool
- [ ] Update `master-session.ts` with new `decide()` method
- [ ] Add stop hook retry logic
- [ ] Update `system-prompt.ts`
- [ ] Add command bypass to `input-router.ts`
- [ ] Remove old triage logic (keep command patterns only)
- [ ] Wire up Master decision flow in `input-router.ts`
- [ ] Add ledger events
- [ ] Test single-message routing

### Phase 2: Hold & Batch
- [ ] Add `heldByProject` map to `InputRouter`
- [ ] Implement `holdInput()` with acknowledgment
- [ ] Implement `onRunCompleted()` callback
- [ ] Implement `routeBatchThroughMaster()`
- [ ] Wire callback in `run-manager.ts`
- [ ] Test hold flow
- [ ] Test batch processing

### Phase 3: Polish
- [ ] Add `/clear-session` command
- [ ] Add observability events
- [ ] Update CLAUDE.md if needed
- [ ] Manual testing with Discord

## Deferred Items (Do Not Implement Yet)

| Item | Reason | Notes |
|------|--------|-------|
| Long-term memory | Architectural complexity | Vector DB, cross-session recall |
| WRKQ integration | Scope creep | Evaluate after core implementation |
| Streaming userMessage | Nice-to-have | Evaluate based on latency feedback |
| Priority queue | Not needed | Master's batching reduces need |
| Per-project compaction | Premature | Global default sufficient |
| Rate limiting | Monitor first | See actual usage |
| Multi-modal routing | Edge case | Default escalate on attachments |

## Quick Reference

### Key Types

```typescript
type MasterAction = 'respond' | 'escalate' | 'mixed';

interface MasterDecision {
  action: MasterAction;
  message: string;
  escalation?: {
    prompt: string;
    conversationContext?: string;
  };
  handledIndices?: number[];
}

interface HeldMessage {
  gatewayId: string;
  input: NormalizedInput;
  receivedAt: number;
}
```

### Command Patterns

```typescript
const COMMAND_PATTERNS = [
  /^\/status\b/i,
  /^\/help\b/i,
  /^\/restart\b/i,
  /^\/info\b/i,
  /^\/clear(?:-session)?\b/i,
];
```

### Decision Flow

```
Input → isSlashCommand? → YES → handleCommand()
                       → NO  → Blaster running? → YES → holdInput()
                                               → NO  → routeThroughMaster()
                                                        → Master.decide()
                                                        → sendSidecarResponse()
                                                        → if escalate: enqueueEscalation()
```

### On Run Completed

```
onRunCompleted(projectId)
  → Get held messages
  → If 1: routeThroughMaster()
  → If >1: routeBatchThroughMaster()
           → Build batch prompt
           → Master.decide()
           → Send combined response
           → If escalate: enqueueEscalation()
```

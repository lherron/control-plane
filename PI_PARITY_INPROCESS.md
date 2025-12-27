# PI Parity Spec: In-Process Capabilities

This spec defines **runtime execution control** capabilities for PI sessions from Rex control-plane (CP).
These capabilities are implemented after preprocess capabilities (see `PI_PARITY_PREPROCESS.md`) and assume
prompt observation, mutation, tool gating, config patching, policy engine, and code injection are already in place.

## Executive Summary

**Scope:** Everything that happens **during active execution** — session lifecycle, real-time control, observability.

**Prerequisites (from PI_PARITY_PREPROCESS.md):**
- PromptContext and prompt pipeline (Stages 1–10)
- Tool pre-gating wrapper
- RuntimePatchStore, PolicyStore, ProjectCodeStore, InjectionRegistry
- Policy engine runtime

**This spec adds:**
- **Session control** — pause/resume/abort/compact/branch/switch/export
- **Session state machine** — formal states and transitions
- **Observability** — run tracking, metrics, event streaming
- **Audit log** — complete decision history
- **CP agent integration** — out-of-band operator surface

---

## 1. Architecture Context

This spec extends the three-layer model from `PI_PARITY_PREPROCESS.md`. The key addition is formalizing
**Layer B runtime state** and **Layer C observability surfaces**.

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer C: CP Agent Tooling Surface                                  │
│  ─────────────────────────────────────────────────────────────────  │
│  Session control + observability tools (this spec)                  │
│  Prompt/config/policy/injection tools (preprocess spec)             │
└─────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer B: Runtime Mutation Layer + Session State                    │
│  ─────────────────────────────────────────────────────────────────  │
│  • Session state machine (idle/running/paused/awaiting/error)       │
│  • Run lifecycle tracking                                           │
│  • AuditLog (all decisions + mutations)                             │
│  • Existing: patches, policy, injections (preprocess spec)          │
└─────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer A: Static Configuration (preprocess spec)                    │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 2. Session State Machine

### 2.1 States

```ts
export type SessionState =
	| 'idle'              // No active run; ready to accept prompts
	| 'running'           // Run in progress; streaming response
	| 'awaiting_permission' // Blocked on tool approval
	| 'paused'            // Manually paused by operator
	| 'compacting'        // Auto or manual compaction in progress
	| 'error'             // Unrecoverable error; requires restart
	| 'stopped';          // Session ended
```

### 2.2 Transitions

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         SESSION STATE MACHINE                                │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│                              ┌──────────┐                                    │
│                              │  idle    │◄────────────────────────┐          │
│                              └────┬─────┘                         │          │
│                                   │                               │          │
│                      prompt() ────┼──── resume() ─────────────────┤          │
│                                   │                               │          │
│                                   ▼                               │          │
│                              ┌──────────┐                         │          │
│                 ┌───────────►│ running  │◄───────────┐            │          │
│                 │            └────┬─────┘            │            │          │
│                 │                 │                  │            │          │
│       approve() │    ┌────────────┼────────────┐     │ resume()   │          │
│                 │    │            │            │     │            │          │
│                 │    ▼            ▼            ▼     │            │          │
│            ┌─────────────┐  ┌──────────┐  ┌─────────────┐         │          │
│            │  awaiting   │  │  paused  │  │ compacting  │         │          │
│            │ _permission │  └──────────┘  └─────────────┘         │          │
│            └─────────────┘       │              │                 │          │
│                 │                │              │                 │          │
│          deny() │                │              │ done            │          │
│                 ▼                ▼              ▼                 │          │
│            ┌─────────────────────────────────────────┐            │          │
│            │              (back to idle)             │────────────┘          │
│            └─────────────────────────────────────────┘                       │
│                                                                              │
│                            abort() / error                                   │
│                                   │                                          │
│                                   ▼                                          │
│                              ┌──────────┐                                    │
│                              │  error   │                                    │
│                              └────┬─────┘                                    │
│                                   │ restart()                                │
│                                   ▼                                          │
│                              ┌──────────┐                                    │
│                              │  idle    │                                    │
│                              └──────────┘                                    │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.3 State data

```ts
export interface SessionStateInfo {
	state: SessionState;
	since: number;                    // Timestamp of last state change
	reason?: string;                  // Why in this state (e.g., pause reason)

	// Present when state is 'running' or 'awaiting_permission'
	activeRun?: {
		runId: string;
		startedAt: number;
		promptTokens: number;
		completionTokens: number;
		toolCallCount: number;
	};

	// Present when state is 'awaiting_permission'
	pendingPermission?: {
		toolName: string;
		toolUseId: string;
		requestedAt: number;
		timeoutAt: number;
	};

	// Present when state is 'paused'
	pausedBy?: string;                // Actor who paused

	// Present when state is 'error'
	error?: {
		code: string;
		message: string;
		recoverable: boolean;
	};
}
```

---

## 3. Control-plane Agent Tools

These tools extend the preprocess tools with session lifecycle and observability operations.

### 3.1 Session control tools
- `session.getState(sessionId) -> SessionStateInfo`
- `session.pause(sessionId, reason?) -> { success, previousState }`
- `session.resume(sessionId) -> { success, previousState }`
- `session.abort(sessionId, runId?, reason?) -> { success, abortedRunId? }`
- `session.restart(sessionId, preserveMessages?) -> { success, newSessionId? }`
- `session.compact(sessionId, customInstructions?, force?) -> { success, tokensBefore, tokensAfter }`
- `session.switch(sessionId, targetSessionPath) -> { success, previousPath }`
- `session.branch(sessionId, entryIndex) -> { success, newSessionPath }`
- `session.export(sessionId, format, outputPath?) -> { success, path?, content? }`
- `session.list(projectId, limit?) -> SessionSummary[]`

### 3.2 Observability tools
- `runs.list(sessionId, limit?, status?) -> RunSummary[]`
- `runs.get(runId) -> RunDetails`
- `events.stream(sessionId, eventTypes?) -> AsyncIterable<SessionEvent>`
- `metrics.get(sessionId) -> SessionMetrics`
- `audit.query(sessionId, filters?) -> AuditEntry[]`

---

## 4. API Endpoints

All endpoints live under the existing `/admin` router and are authenticated by `x-rex-token`.

### 4.1 Session control
- `GET /admin/sessions/:id/state` → SessionStateInfo
- `POST /admin/sessions/:id/pause` → pause session
- `POST /admin/sessions/:id/resume` → resume session
- `POST /admin/sessions/:id/abort` → abort current run
- `POST /admin/sessions/:id/restart` → restart session
- `POST /admin/sessions/:id/compact` → trigger compaction
- `POST /admin/sessions/:id/switch` → switch to different session file
- `POST /admin/sessions/:id/branch` → branch session at entry index
- `POST /admin/sessions/:id/export` → export session transcript

### 4.2 Observability
- `GET /admin/sessions/:id/runs` → list runs
- `GET /admin/runs/:runId` → get run details
- `GET /admin/sessions/:id/events` (SSE) → stream events
- `GET /admin/sessions/:id/metrics` → get session metrics
- `GET /admin/sessions/:id/audit` → query audit log

---

## 5. Run Tracking

### 5.1 Run lifecycle

```ts
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'aborted';

export interface RunSummary {
	runId: string;
	sessionId: string;
	projectId: string;
	status: RunStatus;
	startedAt: number;
	endedAt?: number;
	durationMs?: number;

	// Token usage
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;

	// Tool usage
	toolCallCount: number;
	toolCallsBlocked: number;
	toolCallsApproved: number;

	// Cost estimate
	estimatedCost: number;
}

export interface RunDetails extends RunSummary {
	// Prompt context snapshot (hashes only for efficiency)
	promptContextHash: string;
	composedPromptHash: string;
	userPromptHash: string;

	// Applied mutations
	patchIds: string[];
	injectionIds: string[];
	policyId?: string;

	// Tool call breakdown
	toolCalls: Array<{
		toolUseId: string;
		toolName: string;
		decision: 'allowed' | 'denied' | 'approved' | 'timeout';
		durationMs: number;
		isError: boolean;
	}>;

	// Error details (if failed)
	error?: {
		code: string;
		message: string;
		stack?: string;
	};
}
```

### 5.2 Run correlation

Every event, audit entry, and tool decision must include `runId` for correlation:

```ts
interface RunCorrelation {
	projectId: string;
	sessionId: string;
	runId: string;
}
```

---

## 6. Observability

### 6.1 Session metrics

```ts
export interface SessionMetrics {
	sessionId: string;
	projectId: string;
	createdAt: number;
	lastActivityAt: number;

	// Aggregate stats
	totalRuns: number;
	completedRuns: number;
	failedRuns: number;
	abortedRuns: number;

	// Token usage
	totalPromptTokens: number;
	totalCompletionTokens: number;
	totalTokens: number;

	// Tool usage
	totalToolCalls: number;
	toolCallsBlocked: number;
	toolCallsApproved: number;
	blockRate: number;             // toolCallsBlocked / totalToolCalls

	// Cost
	totalEstimatedCost: number;

	// Context
	currentContextTokens: number;
	contextUtilization: number;    // currentContextTokens / contextWindow
	compactionCount: number;

	// Timing
	averageRunDurationMs: number;
	p50RunDurationMs: number;
	p95RunDurationMs: number;
}
```

### 6.2 Event streaming

Real-time event stream for operators. Extends existing EventHub with admin filters.

```ts
export interface AdminEventFilter {
	sessionId?: string;
	projectId?: string;
	eventTypes?: string[];          // Filter by event type
	includeToolEvents?: boolean;    // Include tool_execution_* events
	includeMessageEvents?: boolean; // Include message_* events
	includeAuditEvents?: boolean;   // Include audit entries
}

// SSE endpoint: GET /admin/sessions/:id/events?filter=...
// Returns: Server-Sent Events stream of SessionEvent | AuditEntry
```

---

## 7. Audit Log

### 7.1 Audit entry types

```ts
export type AuditEntryType =
	// Prompt lifecycle
	| 'prompt.build'           // Prompt context assembled
	| 'prompt.final'           // Final prompt sent to model
	| 'prompt.patch.create'    // Patch created
	| 'prompt.patch.delete'    // Patch deleted
	| 'prompt.patch.expire'    // Patch expired (TTL)

	// Config
	| 'config.patch'           // Config patched
	| 'config.reset'           // Config reset

	// Tool gating
	| 'tool.check'             // Tool permission checked
	| 'tool.approve'           // Tool approved by user
	| 'tool.deny'              // Tool denied by user
	| 'tool.timeout'           // Tool approval timed out
	| 'tool.policy.block'      // Tool blocked by policy
	| 'tool.policy.transform'  // Tool input transformed by policy

	// Code injection
	| 'injection.create'       // Code injected
	| 'injection.remove'       // Code removed
	| 'injection.expire'       // Injection expired (TTL)
	| 'injection.execute'      // Injected code executed

	// Project code
	| 'project.code.create'    // Project code created
	| 'project.code.update'    // Project code updated
	| 'project.code.delete'    // Project code deleted
	| 'project.code.enable'    // Project code enabled
	| 'project.code.disable'   // Project code disabled

	// Session ops
	| 'session.pause'          // Session paused
	| 'session.resume'         // Session resumed
	| 'session.abort'          // Run aborted
	| 'session.restart'        // Session restarted
	| 'session.compact'        // Session compacted
	| 'session.switch'         // Session switched
	| 'session.branch'         // Session branched
	| 'session.export';        // Session exported

export interface AuditEntry {
	entryId: string;
	type: AuditEntryType;
	timestamp: number;

	// Correlation
	projectId: string;
	sessionId: string;
	runId?: string;
	toolUseId?: string;
	patchId?: string;
	injectionId?: string;
	codeId?: string;

	// Actor
	actor: {
		kind: 'user' | 'cp-agent' | 'system' | 'policy';
		id: string;                // User ID, agent name, policy ID
	};

	// Context
	reason?: string;

	// Before/after state (hashes for large content)
	before?: {
		hash?: string;
		value?: unknown;           // For small values
	};
	after?: {
		hash?: string;
		value?: unknown;
	};

	// Type-specific details
	details?: Record<string, unknown>;
}
```

### 7.2 Audit storage

```ts
export interface AuditLog {
	// Write
	append(entry: Omit<AuditEntry, 'entryId'>): Promise<AuditEntry>;

	// Query
	query(filters: AuditQueryFilters): Promise<AuditEntry[]>;
	getByRun(runId: string): Promise<AuditEntry[]>;
	getBySession(sessionId: string, limit?: number): Promise<AuditEntry[]>;
}

export interface AuditQueryFilters {
	sessionId?: string;
	runId?: string;
	types?: AuditEntryType[];
	actorKind?: 'user' | 'cp-agent' | 'system' | 'policy';
	actorId?: string;
	since?: number;
	until?: number;
	limit?: number;
	offset?: number;
}
```

### 7.3 Storage location

- Append-only log per session: `REX_STATE_DIR/audit/<projectId>/<sessionId>.jsonl`
- Index for cross-session queries (optional): `REX_STATE_DIR/audit/index.db` (SQLite)

---

## 8. CP Agent Integration

The CP agent operates out-of-band and uses the same APIs as human operators. This section defines the
integration contract.

### 8.1 Actor identity

All CP agent operations must identify the actor:

```ts
// HTTP header
'x-rex-actor': 'cp-agent:<agent-name>'

// Example
'x-rex-actor': 'cp-agent:workflow-runner'
```

### 8.2 Tool inventory

The CP agent's MCP tool surface mirrors the admin APIs:

| Tool | Maps to |
|------|---------|
| `rex.session.getState` | `GET /admin/sessions/:id/state` |
| `rex.session.pause` | `POST /admin/sessions/:id/pause` |
| `rex.session.resume` | `POST /admin/sessions/:id/resume` |
| `rex.session.abort` | `POST /admin/sessions/:id/abort` |
| `rex.session.restart` | `POST /admin/sessions/:id/restart` |
| `rex.session.compact` | `POST /admin/sessions/:id/compact` |
| `rex.runs.list` | `GET /admin/sessions/:id/runs` |
| `rex.runs.get` | `GET /admin/runs/:runId` |
| `rex.metrics.get` | `GET /admin/sessions/:id/metrics` |
| `rex.audit.query` | `GET /admin/sessions/:id/audit` |

Plus all preprocess tools (`rex.prompt.*`, `rex.config.*`, `rex.tool.*`, `rex.inject.*`, `rex.project.code.*`).

### 8.3 Rate limits

CP agent operations are subject to rate limits to prevent runaway automation:

```ts
export interface AgentRateLimits {
	// Per session
	maxPatchesPerMinute: number;      // Default: 10
	maxInjectionsPerMinute: number;   // Default: 5
	maxAbortsPer5Minutes: number;     // Default: 3

	// Per project
	maxSessionsPer5Minutes: number;   // Default: 10

	// Global
	maxApiCallsPerMinute: number;     // Default: 100
}
```

### 8.4 Audit requirements

All CP agent operations are logged with:
- `actor.kind: 'cp-agent'`
- `actor.id: '<agent-name>'`
- `reason` field (required for mutations)

---

## 9. session-pi Implementation Changes

### 9.1 Session state machine

Formalize `PiSession` states and transitions:

```ts
// packages/session-pi/src/session-state.ts
export class SessionStateMachine {
	private state: SessionState = 'idle';
	private stateInfo: SessionStateInfo;

	transition(to: SessionState, reason?: string): void;
	canTransition(to: SessionState): boolean;
	getState(): SessionStateInfo;

	// State-specific operations
	startRun(runId: string): void;
	awaitPermission(toolName: string, toolUseId: string): void;
	resolvePermission(decision: 'approve' | 'deny' | 'timeout'): void;
	pause(reason: string, actor: string): void;
	resume(): void;
	abort(reason?: string): void;
	setError(error: Error): void;
}
```

### 9.2 Run tracking integration

Wrap PI session operations to track runs:

```ts
// packages/session-pi/src/run-tracker.ts
export class RunTracker {
	startRun(sessionId: string, promptContext: PromptContext): RunSummary;
	recordToolCall(runId: string, toolCall: ToolCallRecord): void;
	endRun(runId: string, status: RunStatus, error?: Error): RunDetails;
	getRun(runId: string): RunDetails | undefined;
	listRuns(sessionId: string, filters?: RunFilters): RunSummary[];
}
```

### 9.3 Session operations

Implement session control operations by wrapping PI SDK capabilities:

```ts
// packages/session-pi/src/session-ops.ts
export class SessionOperations {
	constructor(
		private session: PiSession,
		private stateMachine: SessionStateMachine,
		private auditLog: AuditLog
	) {}

	async pause(reason: string, actor: string): Promise<void>;
	async resume(actor: string): Promise<void>;
	async abort(reason: string, actor: string): Promise<void>;
	async restart(preserveMessages: boolean, actor: string): Promise<void>;
	async compact(instructions?: string, force?: boolean, actor?: string): Promise<CompactionResult>;
	async switchSession(targetPath: string, actor: string): Promise<void>;
	async branch(entryIndex: number, actor: string): Promise<string>;
	async export(format: 'json' | 'html' | 'markdown', actor: string): Promise<string>;
}
```

---

## 10. Open Questions

1. Security model for CP agents: RBAC, separate tokens, audit requirements?
2. Multi-tenant isolation: should audit logs be partitioned by tenant?
3. Retention policy: how long to keep audit logs and run history?
4. Event streaming scale: how many concurrent admin SSE connections to support?
5. Compaction during pause: should compaction be allowed while paused?
6. Branch semantics: should branches be tracked as separate sessions or linked?

---

## 11. Success Criteria

Implementation is complete when:
1. **Session state machine**: All states and transitions are implemented and enforced.
2. **Session control**: pause/resume/abort/compact/branch/switch/export work reliably from CP.
3. **Run tracking**: Every run captures timing, tokens, tool calls, and correlates with audit.
4. **Observability**: Metrics endpoint returns accurate aggregate stats; event stream works in real-time.
5. **Audit trail**: All operations are logged with actor, timestamp, reason, and before/after state.
6. **CP agent integration**: Agent can operate on sessions via MCP tools with proper attribution.

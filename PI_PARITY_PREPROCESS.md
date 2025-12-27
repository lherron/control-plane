# PI Parity Spec: Preprocess Capabilities

This spec defines **pre-execution** runtime control capabilities for PI sessions from Rex control-plane (CP).
These capabilities are implemented first and form the foundation for in-process capabilities (see
`PI_PARITY_INPROCESS.md`).

---

## BLOT: Control-Plane Capability Matrix

### Current Capabilities (What Exists Today)

| Capability | Status | Notes |
|------------|--------|-------|
| **Project Management** | ✅ | CRUD for projects, bindings, sessions |
| **Run Queue** | ✅ | Queued → running → completed state machine |
| **Event Streaming** | ✅ | Real-time events via WebSocket + SSE |
| **Hook Ingestion** | ✅ | Receive hook events from Claude Code processes |
| **Permission Workflow** | ⚠️ Partial | Post-execution only; tool already ran by the time CP decides |
| **Session Backend Routing** | ✅ | pi / agent-sdk / mock / playback backends |
| **Run History** | ✅ | Persisted run index + JSONL event logs |
| **Gateway Abstraction** | ✅ | Discord, terminal, macOS gateways |

### New Capabilities (After Spec Implementation)

| Capability | Priority | Description |
|------------|----------|-------------|
| **Prompt Observability** | P0 | Preview full prompt composition: base + context + skills + tools + code |
| **Tool Pre-Gating** | P0 | Block/approve/transform tool calls **before** execution (no side effects) |
| **Project-Persistent Code** | P0 | Store TypeScript skills/hooks/tools per-project; loaded every session |
| **Prompt Mutation** | P1 | Intercept and patch prompts at runtime with scope + TTL |
| **JIT Code Injection** | P1 | Session-scoped TypeScript skills/hooks/tools with TTL |
| **Runtime Config Patching** | P2 | Hot-patch thinking level, tool policies; controlled restart for model changes |
| **Policy Engine** | P2 | Reusable rules: tool allow/deny lists, input validation, guardrails |

### Gap Closure Summary

```
CURRENT STATE                           AFTER IMPLEMENTATION
─────────────────────────────────────   ─────────────────────────────────────
Session-pi: "black box prompt runner"   Session-pi: full prompt pipeline control
  └─ No prompt visibility                 └─ PromptContext with all components
  └─ Post-execution hooks only            └─ Pre-execution tool gating
  └─ Static config at start               └─ Runtime patches + hot reload
  └─ No project-level code storage        └─ ProjectConfig.code (skills/hooks/tools)
  └─ No policy enforcement                └─ Policy engine with guardrails
```

### Critical Gap: Project-Persistent Code

**Current limitation:** Rex has no way to attach reusable skills, hooks, or tools to a project. Every session
starts with only the PI SDK's built-in capabilities plus whatever the user has in their `.pi/` directory.

**Why this matters:**
- CP agents cannot deploy workflow-specific tooling (e.g., deployment tools, approval workflows)
- No way to enforce project-specific hooks (e.g., security scanning, audit logging)
- Skills must be manually installed per-project; no central management
- Cannot disable/enable capabilities without modifying source files

**After implementation:** `ProjectConfig.code` stores TypeScript source for skills/hooks/tools. These are:
- Loaded automatically for every session in that project
- Managed via API (create/update/delete/enable/disable)
- Compiled once and cached by content hash
- Audited for all changes

---

## Executive Summary

**Scope:** Everything that happens **before or at prompt execution** — configuration, composition, gating decisions.

Core capabilities:
- **Prompt observability** — preview full composition (base + context + skills + tools + hooks + code)
- **Prompt mutation** — intercept/patch before each run with scoped TTL
- **Tool pre-gating** — block/approve/transform tool calls BEFORE execution
- **Runtime config patching** — hot patch or controlled restart
- **Policy engine** — reusable rules + guardrails
- **Code injection** — project-persistent and session-scoped TypeScript skills/hooks/tools

---

## 1. Architecture Overview

### 1.1 Three-layer model

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer C: CP Agent Tooling Surface                                  │
│  ─────────────────────────────────────────────────────────────────  │
│  Out-of-band agent with tools for prompt/config/session/tool ops    │
└─────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer B: Runtime Mutation Layer (ephemeral + auditable)            │
│  ─────────────────────────────────────────────────────────────────  │
│  • Prompt interceptors (transform system prompt per-run)            │
│  • Runtime config patches (model/tools/hooks/skills/settings)       │
│  • Policy engine (tool gating, permission rules, guardrails)        │
│  • All changes scoped to session/run with TTL and audit trail       │
└─────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer A: Static Configuration (persisted project defaults)         │
│  ─────────────────────────────────────────────────────────────────  │
│  • ProjectConfig.sessionBackend (kind: 'pi')                        │
│  • Model/provider/thinking/tools defaults                           │
│  • Persistent code: project-level skills, hooks, tools (TypeScript) │
│  • Stored in CP config store                                        │
└─────────────────────────────────────────────────────────────────────┘
```

### 1.2 Prompt pipeline architecture

The prompt pipeline exposes every stage of prompt composition as structured data with hook points for CP
interception.

```
┌──────────────────────────────────────────────────────────────────────┐
│                        PROMPT PIPELINE                                │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│  1. BASE PROMPT RESOLUTION                                            │
│     ├─ PI default system prompt (tools, guidelines, docs)             │
│     └─ ➤ Hook: onPromptBuildStart(sessionId, runId)                  │
│                                                                       │
│  2. CONTEXT FILES INJECTION                                           │
│     ├─ Global context (agentDir/AGENTS.md)                            │
│     ├─ Ancestor chain (walk up from cwd)                              │
│     └─ Project context (cwd/AGENTS.md, CLAUDE.md)                     │
│                                                                       │
│  3. SKILLS INJECTION                                                  │
│     ├─ Discovered skills from multiple sources                        │
│     └─ Formatted skill name+description (+ file path for source)      │
│                                                                       │
│  4. TOOLS + HOOKS METADATA                                            │
│     ├─ Active tool list (schemas + descriptions)                      │
│     └─ Active hook list (events + paths)                              │
│                                                                       │
│  4.5 PROJECT PERSISTENT CODE (Layer A)                                │
│     ├─ Load ProjectConfig.code.skills (TypeScript → prompt text)      │
│     ├─ Load ProjectConfig.code.hooks (TypeScript → event handlers)    │
│     ├─ Load ProjectConfig.code.tools (TypeScript → callable tools)    │
│     ├─ Compile once per content hash, cache in process                │
│     └─ ➤ Hook: onProjectCodeLoaded(code[], ctx)                      │
│                                                                       │
│  5. STATIC OVERRIDES (Layer A)                                        │
│     ├─ Configured prompt templates or static additions                │
│     └─ Explicit mode: replace vs append                               │
│                                                                       │
│  6. PROMPT CONTEXT SNAPSHOT                                           │
│     ├─ Structured PromptContext produced                              │
│     └─ CP can query this to see full prompt breakdown                 │
│     └─ ➤ Hook: onSystemPromptResolved(prompt, ctx)                   │
│                                                                       │
│  6.5 JIT CODE INJECTION (Layer B)                                     │
│     ├─ Load injected skills (TypeScript → prompt text)                │
│     ├─ Load injected hooks (TypeScript → event handlers)              │
│     ├─ Load injected tools (TypeScript → callable tools)              │
│     ├─ Transpile + cache by content hash                              │
│     └─ ➤ Hook: onInjectionsLoaded(injections[], ctx)                 │
│                                                                       │
│  7. RUNTIME INTERCEPTORS (Layer B)                                    │
│     ├─ CP policy hooks execute in priority order                      │
│     ├─ Each interceptor receives PromptContext + can mutate           │
│     └─ ➤ Hook: onSystemPromptMutate(prompt, ctx) → prompt            │
│                                                                       │
│  8. FINAL SYSTEM PROMPT ASSEMBLY                                      │
│     ├─ Merged result after all interceptors                           │
│     ├─ Date/time and cwd appended (if required by harness)            │
│     └─ ➤ Hook: onPromptReady(finalPrompt, ctx)                       │
│                                                                       │
│  9. USER INPUT (RUN PAYLOAD)                                          │
│     ├─ User prompt (and any attached run metadata)                    │
│     └─ ➤ Hook: onUserPromptResolved(userPrompt, ctx)                  │
│                                                                       │
│ 10. EXECUTION                                                         │
│     └─ Request (system + user) sent to PI AgentSession.prompt()       │
│                                                                       │
└──────────────────────────────────────────────────────────────────────┘
```

The "system prompt override" must not be a dumb string. It must be produced by this pipeline and be
interceptable as data.

The same is true for the **full request**: CP must be able to preview and (policy-)mutate the **user prompt**
in addition to the system prompt, so operators can reason about exactly what the model received for a run.

### 1.3 PI SDK Implementation Foundation

The PI SDK (`@mariozechner/pi-coding-agent`) already exposes the building blocks for this architecture. The
following analysis maps spec requirements to actual PI SDK APIs.

#### Prompt Building APIs

```ts
// pi-mono/packages/coding-agent/src/core/system-prompt.ts
buildSystemPrompt(options: BuildSystemPromptOptions): string

interface BuildSystemPromptOptions {
  customPrompt?: string;              // Replace entire prompt (Layer A override)
  appendSystemPrompt?: string;        // Append to prompt (Layer B patches)
  selectedTools?: ToolName[];         // Control available tools
  skillsSettings?: SkillsSettings;    // Skills discovery config
  cwd?: string;
  agentDir?: string;
  contextFiles?: Array<{path, content}>;  // Pre-loaded (skip discovery)
  skills?: Skill[];                        // Pre-loaded (skip discovery)
}

// Context file discovery (AGENTS.md/CLAUDE.md chain)
loadProjectContextFiles(options): Array<{path, content, source}>
```

**CP integration:** Session-pi can call these functions to build `PromptContext.basePrompt`, `.contextFiles`,
`.skills` before applying Layer B patches.

#### Tool Pre-Gating via Hooks

```ts
// pi-mono/packages/coding-agent/src/core/hooks/types.ts
interface HookAPI {
  on(event: 'tool_call', handler: (event, ctx) => ToolCallEventResult | void): void
  on(event: 'tool_result', handler: (event, ctx) => ToolResultEventResult | void): void
  // ...
}

// Block tool BEFORE execution
interface ToolCallEventResult {
  block?: boolean;      // If true, tool does NOT execute
  reason?: string;      // Error message returned to LLM
}

// pi-mono/packages/coding-agent/src/core/hooks/tool-wrapper.ts
wrapToolsWithHooks<T>(tools: AgentTool[], hookRunner: HookRunner): AgentTool[]
```

**CP integration:** Session-pi must register a hook that calls CP's permission system **before** tool execution.
If permission is denied, return `{ block: true, reason: "..." }` — the tool never runs.

**Current gap:** Session-pi subscribes to events **after** execution. It must instead:
1. Use `wrapToolsWithHooks()` to wrap all tools
2. Register a `tool_call` hook that awaits CP permission
3. Block execution until CP responds (or auto-allow per policy)

#### Session Creation with Full Control

```ts
// pi-mono/packages/coding-agent/src/core/sdk.ts
createAgentSession(options: CreateAgentSessionOptions): Promise<CreateAgentSessionResult>

interface CreateAgentSessionOptions {
  cwd?: string;
  model?: Model<any>;
  thinkingLevel?: ThinkingLevel;

  // Prompt customization (CP can inject)
  systemPrompt?: string | ((defaultPrompt: string) => string);

  // Tools (CP can filter/augment)
  tools?: Tool[];                          // Override built-ins
  customTools?: Array<{path?, tool}>;      // Override discovery
  additionalCustomToolPaths?: string[];    // Merge with discovered

  // Hooks (CP injects permission hook + project hooks)
  hooks?: Array<{path?, factory: HookFactory}>;  // Override discovery
  additionalHookPaths?: string[];                // Merge with discovered

  // Skills & context (CP can curate)
  skills?: Skill[];
  contextFiles?: Array<{path, content}>;
}
```

**CP integration:** Session-pi passes CP-controlled options:
- `systemPrompt`: Function that applies Layer A + Layer B patches
- `hooks`: Include CP permission hook + project-persistent hooks
- `tools`: Built-in + project-persistent tools (filtered by policy)
- `skills`: Discovered + project-persistent skills
- `contextFiles`: Discovered + any CP-injected context

#### Event Subscription

```ts
// Agent events for observability
session.subscribe((event: AgentSessionEvent) => {
  // tool_execution_start, tool_execution_end, agent_end, etc.
});

// Hook events (finer-grained)
type HookEvent =
  | { type: 'tool_call'; toolName; toolCallId; input }
  | { type: 'tool_result'; toolName; toolCallId; input; content; isError; details }
  | { type: 'session'; reason: 'start' | 'compact' | ... }
  | { type: 'agent_start' } | { type: 'agent_end' }
  // ...
```

**CP integration:** Session-pi subscribes to both for full observability, but the critical path is
the `tool_call` hook for pre-execution gating.

---

## 2. Prompt Context Data Model

### 2.1 PromptContext (returned by preview and provided to interceptors)

```ts
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface PromptContext {
	// Identifiers
	sessionId: string;
	runId: string;
	projectId: string;
	cwd: string;

	// Prompt components (observable before merge)
	basePrompt: string; // PI default system prompt
	contextFiles: Array<{
		path: string;
		content: string;
		source: 'global' | 'ancestor' | 'project';
	}>;
	skills: Array<{
		name: string;
		description: string;
		path: string;
		source: string;
	}>;
	tools: Array<{
		name: string;
		description: string;
		schema: Record<string, unknown>;
		source: 'builtin' | 'custom' | 'mcp';
		path?: string; // For custom tools: path to tool module
		mcpServer?: string; // For MCP tools: server name
	}>;
	hooks: Array<{
		path: string;
		events: string[];
	}>;

	// Project-persistent code (Layer A, from ProjectConfig.code)
	projectCode: {
		skills: Array<{
			codeId: string;
			name: string;
			description: string;
			contentHash: string;      // SHA-256 of markdown content
			filePath: string;         // Materialized path for Read tool
			enabled: boolean;
		}>;
		hooks: Array<{
			codeId: string;
			name: string;
			events: string[];
			contentHash: string;
			enabled: boolean;
		}>;
		tools: Array<{
			codeId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			enabled: boolean;
		}>;
	};

	// JIT-injected code (Layer B, session-scoped, from CP agent)
	injections: {
		skills: Array<{
			injectionId: string;
			name: string;
			description: string;
			contentHash: string;      // SHA-256 of markdown content
			filePath: string;         // Materialized path for Read tool
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		hooks: Array<{
			injectionId: string;
			name: string;
			events: string[]; // Which events this hook handles
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		tools: Array<{
			injectionId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
	};

	staticOverrides: {
		systemPrompt?: string;
		appendPrompt?: string;
		mode: 'replace' | 'append';
	};

	// Run input (user message). Present when previewing a specific run, or when provided to preview().
	userPrompt?: string;

	// Runtime state (effective settings/config)
	settings: RuntimeSettings;
	model: {
		provider: string;
		id: string;
		thinkingLevel: ThinkingLevel;
		contextWindow: number;
	};

	// Final composed system prompt (after all stages)
	composedPrompt: string;

	// Final request payload (what is sent to the model for the run).
	// Minimal form is two messages; allow expanding later (assistant/tool/etc).
	requestMessages: Array<{
		role: 'system' | 'user';
		content: string;
	}>;

	// Metadata
	timestamp: number;
	tokenEstimate: number; // estimate for requestMessages (system + user)
}

export interface RuntimeSettings {
	queueMode: 'all' | 'one-at-a-time';
	compaction: {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
	};
	retry: {
		enabled: boolean;
		maxRetries: number;
		baseDelayMs: number;
	};
	hookTimeout: number;
	skills: {
		enabled: boolean;
		include?: string[];
		exclude?: string[];
		customDirs?: string[];
	};
}
```

### 2.2 PromptPatch (mutation input)

```ts
export interface PromptPatch {
	type: 'append' | 'prepend' | 'replace' | 'section-replace' | 'regex';
	target?: 'basePrompt' | 'contextFiles' | 'skills' | 'composedPrompt' | 'userPrompt'; // default: 'composedPrompt'

	content?: string; // append/prepend/replace
	pattern?: string; // regex
	replacement?: string; // regex
	section?: string; // section-replace (e.g. '# Project Context')

	scope: 'run' | 'session';
	ttl?: number;

	reason: string;
	actor: string;
}

export interface PromptPatchResult {
	success: boolean;
	target: NonNullable<PromptPatch['target']>;
	promptBefore: string;
	promptAfter: string;
	tokenDelta: number; // delta for requestMessages (system + user)
	patchId: string;
}
```

Note: `userPrompt` patches are primarily intended to be `scope: 'run'`. If `scope: 'session'` is supported,
it should be restricted to additive transforms (prepend/append/regex) so user intent isn't clobbered.

---

## 3. Control-plane Agent Tools (out-of-band)

The CP agent must have a first-class tool surface to operate on live sessions. These tools are out-of-band:
they do not require the PI session itself to "cooperate" via prompt instructions.

### 3.1 Prompt control tools
- `prompt.preview(sessionId, input?) -> PromptContext`
- `prompt.patch(sessionId, patch: PromptPatch) -> PromptPatchResult`
- `prompt.unpatch(sessionId, patchId) -> { success }`
- `prompt.listPatches(sessionId) -> PromptPatch[]`
- `prompt.history(sessionId, limit?) -> mutation history`
- `prompt.setInterceptor(sessionId, interceptorSpec) -> { success }`

### 3.2 Runtime config tools
- `config.patch(sessionId, patch, scope, ttl?) -> { restartRequired, effectiveConfig }`
- `config.reset(sessionId) -> { success }`
- `config.diff(sessionId) -> { staticConfig, runtimePatches, effectiveConfig }`

### 3.3 Tool gating/policy tools
- `tool.allowlist(sessionId, tools, scope)`
- `tool.denylist(sessionId, tools, scope)`
- `tool.requireApproval(sessionId, tools, approvalPolicy?)`
- `tool.setPolicy(sessionId, policyId)`
- `tool.clearPolicy(sessionId)`
- `tool.preAuthorize(sessionId, toolName, inputPattern?, ttl, maxUses?)`

### 3.4 Project persistent code tools
- `project.code.create(projectId, code: ProjectCode) -> ProjectCodeResult`
- `project.code.update(projectId, codeId, updates) -> ProjectCodeResult`
- `project.code.delete(projectId, codeId) -> { success }`
- `project.code.list(projectId, kind?) -> ProjectCode[]`
- `project.code.get(projectId, codeId) -> ProjectCode`
- `project.code.enable(projectId, codeId) -> { success }`
- `project.code.disable(projectId, codeId) -> { success }`

### 3.5 JIT code injection tools (session-scoped)
- `inject.skill(sessionId, injection: SkillInjection) -> InjectionResult`
- `inject.hook(sessionId, injection: HookInjection) -> InjectionResult`
- `inject.tool(sessionId, injection: ToolInjection) -> InjectionResult`
- `inject.remove(sessionId, injectionId) -> { success }`
- `inject.list(sessionId, kind?) -> CodeInjection[]`
- `inject.get(sessionId, injectionId) -> CodeInjection`

---

## 4. Policy Engine

### 4.1 Policy definition (minimum)

```ts
export interface Policy {
	id: string;
	name: string;
	description: string;
	version: number;

	activation: {
		projects?: string[];
		models?: string[];
		always?: boolean;
	};

	tools: {
		allow?: string[];
		deny?: string[];
		requireApproval?: string[];
		inputValidation?: Array<{
			tool: string;
			rules: Array<{
				path: string; // JSON path in input
				pattern?: string;
				notPattern?: string;
				maxLength?: number;
				transform?: 'redact' | 'truncate' | 'reject';
			}>;
		}>;
	};

	prompt: {
		interceptors?: Array<{
			priority: number;
			type: 'append' | 'prepend' | 'template';
			content: string;
		}>;
		blockedPatterns?: string[];
		requiredPatterns?: string[];
	};

	guardrails: {
		maxTokensPerRun?: number;
		maxToolCallsPerRun?: number;
		maxCostPerRun?: number;
		maxRunDuration?: number;
		blockedOutputPatterns?: string[];
	};
}
```

### 4.2 Policy engine runtime contract
At runtime, the policy engine must support:
- Prompt validation (block before execution; system + user)
- Prompt interceptors (mutate before execution; system + user)
- Tool checks (block/require-approval/transform input before tool execution)
- Guardrail checks (token/cost/time/tool-count)

---

## 5. API Endpoints

All endpoints live under the existing `/admin` router and are authenticated by `x-rex-token`.

### 5.1 Prompt control
- `POST /admin/sessions/:id/prompt/preview -> PromptContext` (optionally accepts `userPrompt` to preview full request)
- `POST /admin/sessions/:id/prompt/patch -> PromptPatchResult`
- `DELETE /admin/sessions/:id/prompt/patches/:patchId`
- `GET /admin/sessions/:id/prompt/patches`
- `GET /admin/sessions/:id/prompt/history`

### 5.2 Config control
- `POST /admin/sessions/:id/config/patch`
- `POST /admin/sessions/:id/config/reset`
- `GET /admin/sessions/:id/config/diff`

### 5.3 Tool policy control
- `POST /admin/sessions/:id/tools/allowlist`
- `POST /admin/sessions/:id/tools/denylist`
- `POST /admin/sessions/:id/tools/require-approval`
- `POST /admin/sessions/:id/policy`
- `DELETE /admin/sessions/:id/policy`
- `POST /admin/sessions/:id/tools/pre-authorize`

### 5.4 Project persistent code
- `POST /admin/projects/:id/code` → create skill/hook/tool
- `GET /admin/projects/:id/code` → list all project code
- `GET /admin/projects/:id/code/:codeId` → get code details
- `PUT /admin/projects/:id/code/:codeId` → update code
- `DELETE /admin/projects/:id/code/:codeId` → delete code
- `POST /admin/projects/:id/code/:codeId/enable` → enable code
- `POST /admin/projects/:id/code/:codeId/disable` → disable code

### 5.5 JIT code injection (session-scoped)
- `POST /admin/sessions/:id/inject/skill` → inject a skill
- `POST /admin/sessions/:id/inject/hook` → inject a hook
- `POST /admin/sessions/:id/inject/tool` → inject a tool
- `GET /admin/sessions/:id/injections` → list all injections
- `GET /admin/sessions/:id/injections/:injectionId` → get injection details
- `DELETE /admin/sessions/:id/injections/:injectionId` → remove injection

---

## 6. session-pi Implementation Changes

### 6.0 Current Implementation Gaps

The current `session-pi` implementation (see `packages/session-pi/src/pi-session.ts`) has explicit limitations
documented in the source:

```ts
// Current code (lines 45-56):
/**
 * KNOWN LIMITATION - Permission Gating:
 * Currently, pi tools execute before Rex's permission system can block them.
 * The emitHookForEvent() method emits hooks AFTER pi has already started/finished
 * tool execution, so Rex permission decisions can't prevent the action in time.
 */
```

**Root cause:** Session-pi calls `createAgentSession()` with minimal options:

```ts
// Current: minimal integration
const { session } = await createAgentSession({
  cwd: this.config.cwd,
  model,
  thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
  getApiKey: defaultGetApiKey(),
  additionalCustomToolPaths: this.config.additionalTools,
  sessionManager,
});

// Then subscribes to events (post-execution):
this.unsubscribe = this.agentSession.subscribe((event) => {
  // Events arrive AFTER tools execute
  this.emitHookForEvent(piEvent);  // Too late to block
});
```

**Required: full pipeline integration**

```ts
// After: full control
const { session } = await createAgentSession({
  cwd: this.config.cwd,
  model,
  thinkingLevel,
  getApiKey: defaultGetApiKey(),

  // Inject CP-controlled prompt
  systemPrompt: (defaultPrompt) => this.buildControlledPrompt(defaultPrompt),

  // Include project-persistent tools + built-ins
  tools: this.getProjectTools(),
  customTools: this.getProjectCustomTools(),

  // Include CP permission hook + project hooks
  hooks: [{
    factory: (pi) => {
      // PRE-EXECUTION: block until CP approves
      pi.on('tool_call', async (event) => {
        const decision = await this.requestPermission(event);
        if (!decision.approved) {
          return { block: true, reason: decision.reason };
        }
      });
    }
  }, ...this.getProjectHooks()],

  // Include project-persistent skills
  skills: this.getProjectSkills(),

  sessionManager,
});
```

### 6.1 Prompt context builder
`packages/session-pi` must build `PromptContext` by reusing PI SDK internals where possible (or mirroring
its builder logic):
- `buildSystemPrompt()` (PI default base prompt)
- `loadProjectContextFiles()` (AGENTS/CLAUDE chain)
- `loadSkills()` (skills discovery)
- tool list from `createAgentSession()` config
- user prompt / run input (when available, or passed in for preview) + final `requestMessages`

### 6.2 Prompt interception layer
Introduce a `PromptInterceptor` between CP and the PI SDK that:
- produces a base `PromptContext`,
- applies runtime patches and policy interceptors in priority order,
- logs before/after into the audit log,
- supports `preview()` without executing.

### 6.3 Tool gating wrapper (pre-execution)
Wrap tools so that the permission/policy check happens **before** tool execution.
Denied tools must not execute and must return a tool error result to the model.

### 6.4 Runtime config patching
Add a runtime patch application mechanism that can:
- apply thinking level changes without restart,
- adjust tool policies dynamically,
- handle restart-required changes (model changes, tool list changes) via controlled restart workflow.

---

## 7. Storage Components

### 7.1 RuntimePatchStore
- Stores prompt patches and config patches keyed by session, with TTL expiration.
- Supports scope: run (apply-once) vs session.

### 7.2 PolicyStore
- Stores policies (CRUD), supports activation and retrieving effective policies per session/project/model.

### 7.3 ProjectCodeStore
- Stores project-persistent code (skills, hooks, tools) in ProjectConfig.
- Persisted to `REX_STATE_DIR/projects/<projectId>/config.json`.
- **Skills**: Stored as markdown; materialized to disk at session start for Read tool access.
- **Hooks/Tools**: Stored as TypeScript; transpiled in-memory and passed directly to PI SDK.
- Compiled modules cached by content hash (shared with InjectionRegistry).

### 7.4 InjectionRegistry
- Stores active session-scoped code injections keyed by session + injectionId.
- Maintains compiled module cache keyed by content hash (SHA-256).
- Handles TTL expiration and scope-based cleanup (run vs session).

---

## 8. Project Persistent Code (Critical Capability)

> **This is the most significant new capability.** Without project-persistent code, Rex cannot deploy
> reusable automation, enforce project-specific policies, or provide custom tooling to sessions.

Project-level skills, hooks, and tools that persist across all sessions for a project. These are stored in
`ProjectConfig.code` and loaded at pipeline Stage 4.5 for every prompt execution.

### 8.0 Why Project-Persistent Code is Critical

**The problem today:**
- PI SDK discovers skills/hooks/tools from `.pi/` directories in the project filesystem
- Rex has no visibility into or control over what's discovered
- CP agents cannot deploy capabilities without modifying the user's filesystem
- No central management, no enable/disable, no audit trail

**What this enables:**

| Use Case | Without Project Code | With Project Code |
|----------|---------------------|-------------------|
| **Deployment workflow** | User must manually install skill | CP creates `deploy` skill with approval gates |
| **Security scanning** | No enforcement | Project hook scans all bash commands pre-execution |
| **Audit logging** | Post-hoc event analysis | Hook captures every tool call to external system |
| **Custom tools** | User installs per-project | CP deploys `jira-create`, `slack-notify` tools |
| **Team standards** | README instructions | Skill enforces code review, testing patterns |
| **Temporary restrictions** | Restart session | Disable tool via API, re-enable when done |

**Example: Production deployment workflow**

```markdown
# Project skill (stored as markdown, materialized to disk)
# File: deploy-workflow/SKILL.md

---
name: deploy-workflow
description: Production deployment checklist and approval workflow
---

## Production Deployment Protocol

Before any production deployment:
1. Run /preflight to verify staging tests passed
2. Check deployment window (only 10am-4pm PST, not Fridays)
3. Generate deployment manifest and request human approval
4. After deployment, run /verify and post to #deployments
```

```ts
// Project hook (stored as TypeScript, transpiled in-memory)
// Blocks production deploys outside window
export default function(pi: HookAPI): void {
  pi.on('tool_call', async (event) => {
    if (event.toolName === 'deploy' && event.input.environment === 'production') {
      const hour = new Date().getUTCHours();
      const day = new Date().getUTCDay();
      if (day === 5 || hour < 17 || hour > 23) { // PST business hours
        return { block: true, reason: 'Production deploys blocked outside deployment window' };
      }
    }
  });
}
```

```ts
// Project tool (stored as TypeScript, transpiled in-memory)
// /preflight command
export const description = 'Run pre-deployment verification checks';
export const schema = Type.Object({ environment: Type.String() });
export async function execute(params) {
  // Check staging tests, verify no active incidents, etc.
  return { content: [{ type: 'text', text: 'Preflight passed: all checks green' }] };
}
```

All three are stored in `ProjectConfig.code`, loaded every session, and managed via API. Skills are
materialized to disk so the agent can read them; hooks and tools are passed directly to the PI SDK.

### 8.1 Data model

Skills are stored as **markdown** (materialized to disk for Read tool access).
Hooks and tools are stored as **TypeScript** (transpiled in-memory, passed directly to PI SDK).

```ts
// Common fields for all project-persistent code
interface ProjectCodeCommon {
	codeId: string;             // Generated UUID
	name: string;               // Human-readable identifier (e.g., "deploy-workflow")
	contentHash: string;        // SHA-256 of content field
	enabled: boolean;           // Can be disabled without deletion
	priority: number;           // Execution/load order (lower = first)
	createdAt: number;
	createdBy: string;          // Actor who created it
	updatedAt: number;
	updatedBy: string;          // Actor who last modified it
}

// Skills: stored as markdown, materialized to disk
export interface ProjectSkillCode extends ProjectCodeCommon {
	kind: 'skill';
	description: string;        // Short description (shown in system prompt)
	markdown: string;           // Full SKILL.md content (with frontmatter)
	// Materialized to: REX_STATE_DIR/projects/<projectId>/skills/<name>/SKILL.md
}

// Hooks: stored as TypeScript, transpiled in-memory
export interface ProjectHookCode extends ProjectCodeCommon {
	kind: 'hook';
	events: string[];           // Which events to handle
	typescript: string;         // TypeScript source (exports HookFactory)
}

// Tools: stored as TypeScript, transpiled in-memory
export interface ProjectToolCode extends ProjectCodeCommon {
	kind: 'tool';
	description: string;        // Tool description for LLM
	schema: Record<string, unknown>;  // TypeBox schema for parameters
	typescript: string;         // TypeScript source (exports CustomToolFactory)
}

export type ProjectCode = ProjectSkillCode | ProjectHookCode | ProjectToolCode;

export interface ProjectCodeResult {
	success: boolean;
	codeId: string;
	contentHash: string;
	compiled: boolean;          // For hooks/tools: transpilation succeeded
	materialized?: string;      // For skills: path where SKILL.md was written
	error?: string;
}
```

### 8.2 ProjectConfig extension

```ts
export interface ProjectConfig {
	// ... existing fields ...

	// Persistent code (Layer A)
	code: {
		skills: ProjectSkillCode[];
		hooks: ProjectHookCode[];
		tools: ProjectToolCode[];
	};
}
```

### 8.3 Content formats and contracts

**Skills** are markdown files following the [Agent Skills spec](https://agentskills.io/specification):

```markdown
---
name: my-skill
description: Short description for system prompt
---

# Skill Content

The agent reads this via the Read tool when it decides to use the skill.
```

**Hooks** are TypeScript modules exporting a `HookFactory`:

```ts
import type { HookAPI } from '@mariozechner/pi-coding-agent';

export default function(pi: HookAPI): void {
  pi.on('tool_call', async (event, ctx) => {
    // Return { block: true, reason: "..." } to block
  });
}
```

**Tools** are TypeScript modules exporting a `CustomToolFactory`:

```ts
import { Type } from '@sinclair/typebox';

export default function(pi: ToolAPI) {
  return {
    name: 'my-tool',
    label: 'My Tool',
    description: 'Tool description for LLM',
    parameters: Type.Object({ input: Type.String() }),
    async execute(toolCallId, params, signal) {
      return { content: [{ type: 'text', text: 'result' }] };
    },
  };
}
```

### 8.4 Lifecycle

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    PROJECT PERSISTENT CODE LIFECYCLE                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  1. CREATION (via API or CP agent)                                           │
│     ├─ Validate content (markdown syntax for skills, TS syntax for others)   │
│     ├─ Compute content hash (SHA-256)                                        │
│     ├─ For hooks/tools: transpile TypeScript, validate exports               │
│     ├─ Store in ProjectConfig.code                                           │
│     └─ Persist ProjectConfig to disk                                         │
│                                                                              │
│  2. ACTIVATION (at session start, pipeline Stage 4.5)                        │
│     ├─ Load all enabled code from ProjectConfig.code                         │
│     │                                                                        │
│     ├─ SKILLS (markdown → disk → PI SDK Skill):                              │
│     │   ├─ Materialize to: STATE_DIR/projects/<id>/skills/<name>/SKILL.md   │
│     │   └─ Pass to PI: { name, description, filePath, baseDir, source }     │
│     │                                                                        │
│     ├─ HOOKS (TypeScript → in-memory → PI SDK HookFactory):                  │
│     │   ├─ Retrieve compiled module from cache (by hash)                     │
│     │   └─ Pass to PI: { factory: compiledHookFactory }                     │
│     │                                                                        │
│     ├─ TOOLS (TypeScript → in-memory → PI SDK CustomAgentTool):              │
│     │   ├─ Retrieve compiled module from cache (by hash)                     │
│     │   └─ Pass to PI: { tool: compiledToolInstance }                       │
│     │                                                                        │
│     └─ Emit: onProjectCodeLoaded(code[], ctx)                               │
│                                                                              │
│  3. EXECUTION                                                                │
│     ├─ Skills: agent reads via Read tool when task matches description       │
│     ├─ Hooks: handlers invoked on matching events                            │
│     ├─ Tools: execute() called when LLM invokes tool                         │
│     └─ All executions audited with codeId                                    │
│                                                                              │
│  4. MANAGEMENT                                                               │
│     ├─ Enable/disable without deletion                                       │
│     ├─ Update in place (new contentHash, re-materialize/re-transpile)        │
│     ├─ Delete removes from ProjectConfig + cleans up materialized files      │
│     └─ All changes audited                                                   │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 8.5 Differences from JIT injection

| Aspect | Project Persistent | JIT Injection |
|--------|-------------------|---------------|
| **Scope** | Project (all sessions) | Session or run |
| **Lifetime** | Until deleted | TTL or session end |
| **Storage** | ProjectConfig (Layer A) | InjectionRegistry (Layer B) |
| **Use case** | Standard workflows, policies | Ad-hoc, workflow-specific |
| **Enable/disable** | Yes | No (remove only) |

### 8.6 PI SDK Integration

This section documents exactly what session-pi passes to `createAgentSession()` for project-persistent code.

```ts
// session-pi integration with project-persistent code
const projectConfig = await loadProjectConfig(projectId);
const stateDir = process.env.REX_STATE_DIR || '~/.rex/state';

// 1. SKILLS: Materialize markdown to disk, pass Skill objects
const projectSkills: Skill[] = [];
for (const skill of projectConfig.code.skills.filter(s => s.enabled)) {
  const skillDir = `${stateDir}/projects/${projectId}/skills/${skill.name}`;
  const skillPath = `${skillDir}/SKILL.md`;
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(skillPath, skill.markdown);

  projectSkills.push({
    name: skill.name,
    description: skill.description,
    filePath: skillPath,           // Agent reads this via Read tool
    baseDir: skillDir,
    source: 'rex-project',
  });
}

// 2. HOOKS: Transpile TypeScript in-memory, pass HookFactory objects
const projectHooks: Array<{ factory: HookFactory }> = [];
for (const hook of projectConfig.code.hooks.filter(h => h.enabled)) {
  const factory = await transpileHook(hook.typescript, hook.contentHash);
  projectHooks.push({ factory });
}

// 3. TOOLS: Transpile TypeScript in-memory, pass CustomAgentTool objects
const projectTools: Array<{ tool: CustomAgentTool }> = [];
for (const tool of projectConfig.code.tools.filter(t => t.enabled)) {
  const toolInstance = await transpileTool(tool.typescript, tool.contentHash);
  projectTools.push({ tool: toolInstance });
}

// 4. Pass to createAgentSession
const { session } = await createAgentSession({
  cwd: projectConfig.rootDir,
  model,
  thinkingLevel,

  // Merge discovered skills with project-persistent skills
  skills: [...discoveredSkills, ...projectSkills],

  // Include CP permission hook + project-persistent hooks
  hooks: [
    { factory: createCPPermissionHook(permissionManager) },
    ...projectHooks,
  ],

  // Pass project-persistent tools (built-ins handled separately)
  customTools: projectTools,

  // ... other options
});
```

**Key points:**
- Skills require disk materialization because the agent reads them via the Read tool
- Hooks and tools are passed as in-memory objects (no disk needed)
- The `path` field in hooks/customTools is optional; we omit it for project code
- Transpilation is cached by content hash (SHA-256) for performance

---

## 9. JIT Code Injection

CP agents can inject skills (markdown), hooks (TypeScript), and tools (TypeScript) **immediately before prompt
execution**. This enables dynamic workflow customization without pre-deploying code to the session environment.

### 9.1 Core data model

Like project-persistent code, JIT injections use **markdown for skills** and **TypeScript for hooks/tools**.

```ts
// Common fields for all injections
interface CodeInjectionCommon {
	injectionId: string;        // Generated UUID
	name: string;               // Human-readable identifier
	contentHash: string;        // SHA-256 of content field
	scope: 'run' | 'session';   // Lifecycle scope
	ttl?: number;               // Seconds until expiration (from injection time)
	expiresAt?: number;         // Computed: injectionTime + ttl
	reason: string;             // Why this injection exists
	actor: string;              // Who injected it (e.g., 'cp-agent:workflow-runner')
	injectedAt: number;         // Timestamp
}

// Skill injection: adds instructions to the system prompt (markdown, materialized to disk)
export interface SkillInjection extends CodeInjectionCommon {
	kind: 'skill';
	description: string;        // Short description for prompt
	markdown: string;           // Full SKILL.md content (with frontmatter)
	// Materialized to: STATE_DIR/sessions/<sessionId>/skills/<name>/SKILL.md
}

// Hook injection: registers event handlers (TypeScript, transpiled in-memory)
export interface HookInjection extends CodeInjectionCommon {
	kind: 'hook';
	events: string[];           // Which events to handle: ['tool_call', 'tool_result', ...]
	typescript: string;         // TypeScript source (exports HookFactory)
}

// Tool injection: adds a callable tool (TypeScript, transpiled in-memory)
export interface ToolInjection extends CodeInjectionCommon {
	kind: 'tool';
	description: string;        // Tool description for LLM
	schema: Record<string, unknown>; // TypeBox schema for parameters
	typescript: string;         // TypeScript source (exports CustomToolFactory)
}

export type CodeInjection = SkillInjection | HookInjection | ToolInjection;

export interface InjectionResult {
	success: boolean;
	injectionId: string;
	contentHash: string;
	compiled: boolean;          // For hooks/tools: transpilation succeeded
	materialized?: string;      // For skills: path where SKILL.md was written
	error?: string;             // Validation or transpilation error
	expiresAt?: number;
}
```

### 9.2 Content formats by injection kind

#### Skill injection format (markdown)

Skills are markdown files following the Agent Skills spec. They are materialized to disk so the agent
can read them via the Read tool.

```markdown
---
name: deployment-workflow
description: Production deployment checklist and approval workflow
---

# Deployment Workflow

When deploying to production:
1. Run /preflight to verify readiness
2. Generate deployment manifest
3. Request human approval before proceeding
```

#### Hook injection contract (TypeScript)

```ts
// Same format as PI SDK hooks
import type { HookAPI, HookEvent, HookEventContext } from '@mariozechner/pi-coding-agent';

export default function(pi: HookAPI): void {
	pi.on('tool_call', async (event: HookEvent, ctx: HookEventContext) => {
		if (event.toolName === 'bash' && event.input.command.includes('rm -rf')) {
			return { block: true, reason: 'Destructive command blocked by workflow policy' };
		}
	});

	pi.on('tool_result', async (event: HookEvent, ctx: HookEventContext) => {
		// Can inspect/modify tool results
	});
}
```

#### Tool injection contract

```ts
import { Type, type Static } from '@sinclair/typebox';

// Schema definition
export const schema = Type.Object({
	environment: Type.Union([Type.Literal('staging'), Type.Literal('production')]),
	version: Type.String(),
	dryRun: Type.Optional(Type.Boolean()),
});

export const description = 'Deploy the application to the specified environment';

// Execute function
export async function execute(
	params: Static<typeof schema>,
	signal?: AbortSignal
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
	const { environment, version, dryRun } = params;
	// ... implementation
	return {
		content: [{ type: 'text', text: `Deployed v${version} to ${environment}` }],
	};
}
```

### 9.3 Injection lifecycle

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         INJECTION LIFECYCLE                                  │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  1. INJECTION REQUEST                                                        │
│     ├─ CP agent calls inject.skill/hook/tool(sessionId, injection)          │
│     ├─ Validate content (markdown for skills, TypeScript for hooks/tools)   │
│     └─ Compute content hash (SHA-256)                                        │
│                                                                              │
│  2. PROCESSING (type-specific)                                               │
│     │                                                                        │
│     ├─ SKILLS (markdown):                                                    │
│     │   └─ Validate frontmatter (name, description required)                │
│     │                                                                        │
│     ├─ HOOKS/TOOLS (TypeScript):                                             │
│     │   ├─ Check module cache by content hash                                │
│     │   ├─ If miss: transpile TypeScript → JavaScript via esbuild           │
│     │   ├─ Validate exports match expected contract                          │
│     │   └─ Cache compiled module                                             │
│     │                                                                        │
│                                                                              │
│  3. REGISTRATION                                                             │
│     ├─ Store in InjectionRegistry keyed by sessionId + injectionId          │
│     ├─ Emit audit entry: injection.created                                   │
│     └─ Return InjectionResult with injectionId                               │
│                                                                              │
│  4. ACTIVATION (per-run, at pipeline Stage 6.5)                              │
│     ├─ Load all session injections not yet expired                           │
│     │                                                                        │
│     ├─ SKILLS: materialize to disk, pass filePath to PI SDK                 │
│     ├─ HOOKS: pass HookFactory directly to PI SDK                           │
│     ├─ TOOLS: pass CustomAgentTool directly to PI SDK                       │
│     │                                                                        │
│     └─ Emit: onInjectionsLoaded(injections[], ctx)                          │
│                                                                              │
│  5. EXECUTION                                                                │
│     ├─ Skills: agent reads via Read tool when task matches description       │
│     ├─ Hooks: handlers invoked on matching events                            │
│     ├─ Tools: execute() called when LLM invokes tool                         │
│     └─ All executions are audited with injectionId                           │
│                                                                              │
│  6. CLEANUP                                                                  │
│     ├─ scope: 'run' → unload after run completes                            │
│     ├─ scope: 'session' → unload on session end or explicit remove          │
│     ├─ TTL expiration → automatic removal + audit entry                      │
│     ├─ Skills: delete materialized SKILL.md file                             │
│     └─ inject.remove() → immediate removal + audit entry                    │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 9.4 Security model

**Trust boundary:** Injected code runs with the same permissions as the PI session (file system, network, etc.).
CP agent injection is a privileged operation; abuse prevention is via:

1. **Authentication:** Injection endpoints require valid `x-rex-token` with appropriate scope.
2. **Actor attribution:** Every injection records `actor` field for audit trail.
3. **Content hashing:** Same source = same hash = deterministic behavior.
4. **Audit logging:** All injection CRUD operations and executions are logged.
5. **TTL enforcement:** Injections cannot persist indefinitely without explicit renewal.
6. **Policy integration:** Injected tools are subject to the same tool gating policies as built-in tools.

**Not in scope (v1):**
- VM isolation / sandboxing of injected code
- Fine-grained capability restrictions per injection
- Code signing or allowlist verification

### 9.5 Caching and performance

- **Module cache:** Compiled JavaScript is cached by content hash (SHA-256).
- **Cache scope:** Process-wide (shared across sessions for same code).
- **Cache invalidation:** Content-addressed; new source = new hash = new entry.
- **Transpilation:** Uses esbuild for fast TypeScript → JavaScript conversion.
- **Cold start:** First injection of new code incurs ~10-50ms transpile cost.
- **Warm start:** Cached modules load in <1ms.

---

## 10. Open Questions

1. Interceptor execution model: synchronous transforms only, or allow async/LLM-backed policies?
2. Patch conflict resolution: priority-based merge vs last-write-wins per field/section?
3. Prompt caching impact: preserve cache hits by patching at the end vs targeted section-replace?
4. Code injection sandboxing: should v2 add VM isolation or capability restrictions?
5. Code review workflow: should there be an approval process for new code content hashes?
6. Project code versioning: should code updates create a version history for rollback?

---

## 11. Success Criteria

### 11.1 Implementation Phases

**Phase 1: Foundation (P0)**
| Milestone | Verification |
|-----------|--------------|
| Tool pre-gating | `tool_call` hook blocks BEFORE execution; denied tools return error to LLM |
| Prompt observability | `prompt.preview` returns `PromptContext` with all components |
| Project-persistent code storage | `ProjectConfig.code` CRUD works; skills/hooks/tools stored + retrieved |
| Project code loading | Project code loads at session start; appears in `PromptContext.projectCode` |

**Phase 2: Runtime Control (P1)**
| Milestone | Verification |
|-----------|--------------|
| Prompt mutation | `prompt.patch` changes visible in subsequent `prompt.preview` and applied to runs |
| JIT code injection | `inject.skill/hook/tool` works; injections appear in `PromptContext.injections` |
| Injection lifecycle | TTL expiration, scope-based cleanup work correctly |

**Phase 3: Policy & Config (P2)**
| Milestone | Verification |
|-----------|--------------|
| Policy engine | Policies consistently block/allow/transform tool calls per rules |
| Runtime config | `config.patch` applies next run; restart-required changes trigger controlled restart |
| Guardrails | Token/cost/time/tool-count limits enforced |

### 11.2 Acceptance Criteria (Full Implementation)

Implementation is complete when:
1. **Tool pre-gating**: tools requiring approval block *before* executing, and denials prevent side effects.
2. **Prompt observability**: `prompt.preview` returns full breakdown (base + context + skills + project code +
   injections) and the full request (system + user) when a run input is available/provided.
3. **Project persistent code**: Skills/hooks/tools in `ProjectConfig.code` are loaded for every session,
   can be enabled/disabled, and all changes are audited. This is the **critical new capability**.
4. **Prompt mutation**: `prompt.patch` changes are visible in subsequent `prompt.preview` and applied to runs.
5. **JIT code injection**: CP agent can inject session-scoped skills/hooks/tools via TypeScript, they execute
   correctly, and are cleaned up per scope/TTL with full audit trail.
6. **Runtime config**: `config.patch` changes apply next run, with explicit restart semantics where required.
7. **Policy enforcement**: policies consistently block/allow/transform tool calls per rules and guardrails.

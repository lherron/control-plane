# AGENTS_SDK.md — Claude Code Session Backend via Agents SDK

This document proposes an **alternative session manager** to the current `tmux + claude` backend.
Instead of driving Claude Code through tmux key injection and shell hooks, the new backend uses the
**Anthropic Claude Agent SDK** to spawn and control Claude Code as a subprocess from Node/TypeScript.

Goal: keep Rex’s existing **Gateway ↔ Control Plane** contract stable, while swapping the
**SessionBackend** implementation.

---

## 1) Current (tmux) architecture recap

Today Rex vNext runs Claude Code like this:

```
Gateway (Discord) ──WS──> Control Plane ──(SessionBackend)──> tmux ──> claude
                                         ^
                                         └──HTTP /hooks  <── rex-hook (Claude Code shell hooks)
```

- **Input injection**: `TmuxClaudeBackend.sendUserPrompt()` uses `tmux send-keys`.
- **Progress/completion**: Claude Code shell hooks spawn `rex-hook`, which POSTs hook payloads to CP.
- **Permissions**: `PermissionRequest` hook blocks; CP renders approve/deny UI; decision is returned to
  Claude Code via `rex-hook` stdout JSON.

This works, but it adds operational friction:
- tmux required
- hook events create many short-lived hook processes
- CP learns about session state indirectly (via hooks/transcripts)

---

## 2) Target architecture (Agents SDK backend)

With Agents SDK, Rex controls Claude Code directly (still a local Claude Code subprocess), and
receives hook/tool lifecycle events programmatically.

```
Gateway (Discord) ──WS──> Control Plane ──(SessionBackendRouter)──> Session Backend
                                                            ├── tmux-claude (existing)
                                                            └── agents-sdk (new)

agents-sdk backend:
  - spawns Claude Code subprocess via @anthropic-ai/claude-agent-sdk
  - streams SDK messages + hooks into CP (no external rex-hook required)
```

Key properties:
- **No tmux dependency** for the agents-sdk path.
- **Hook ingestion becomes in-process**, so no `/hooks/*` round-trip is required for that backend.
- CP retains the existing **RunManager** queueing rule: **1 active run per project**.

---

## 3) Required architecture changes

### 3.1 Make `ProjectConfig` backend-agnostic

`ProjectConfig` currently requires `tmuxSession: string`, which leaks the tmux implementation into
the data model and CLI/admin APIs.

Proposed shape:

```ts
type SessionBackendKind = 'tmux-claude' | 'agents-sdk' | 'mock';

type SessionBackendConfig =
	| { kind: 'tmux-claude'; tmuxSession: string; claudeCmd?: string[] }
	| {
			kind: 'agents-sdk';
			model?: 'haiku' | 'sonnet' | 'opus' | 'inherit';
			allowedTools?: string[];
			// where Claude Code runs (usually project root)
			cwdMode?: 'project_root' | 'rex_state_dir';
			// optional: load Claude Code settings from project/local
			settingSources?: Array<'project' | 'local' | 'user'>;
	  };

export interface ProjectConfig {
	projectId: string;
	rootDir: string;
	createdAt: number;
	permissionPolicy?: PermissionPolicy;
	sessionBackend?: SessionBackendConfig; // default: tmux-claude
}
```

Implications:
- `@rex/control-plane` admin routes accept `sessionBackend` (and stop requiring `tmuxSession`).
- `@rex/cli` gets `--backend tmux-claude|agents-sdk` plus backend-specific flags.
- `SessionStatus` becomes backend-agnostic (e.g. `pid?`, `backendKind`, `claudeSessionId?`).

### 3.2 Route sessions per project (not a single global env)

Today CP chooses a backend globally via `REX_SESSION_BACKEND`.
To make “agents-sdk is an alternative option” practical, CP should route per-project:

- Add a `SessionBackendRouter implements SessionBackend`
  - looks up `project.sessionBackend.kind`
  - delegates to `TmuxClaudeBackend` or `AgentsSdkClaudeBackend`

This enables mixed fleets (some projects on tmux, some on agents-sdk) without running multiple CPs.

### 3.3 Unify hook/event handling behind a single in-process boundary

Currently, the tmux path sends hook payloads over HTTP (`/hooks/event`, `/hooks/permission`).
The agents-sdk path will have those payloads in-process.

To avoid duplicating run/permission logic, introduce a small internal service:

- `HookEventBus` (or `SessionEventBus`)
  - `emitHook(projectId, hookPayload)`
  - `requestPermission(projectId, hookPayload) -> HookPermissionResponse`

Then:
- `hooks-router` becomes a thin adapter: HTTP → `HookEventBus`
- `AgentsSdkClaudeBackend` becomes a thin adapter: SDK hooks → `HookEventBus`

---

## 4) New package: `@rex/session-agents-sdk`

Add a sibling package to `@rex/session-tmux-claude`:

```
packages/
  session-agents-sdk/        # NEW: AgentsSdkClaudeBackend (Claude Code via Agents SDK)
    src/
      agents-sdk-backend.ts  # implements SessionBackend
      agent-session.ts       # per-project subprocess + queue + lifecycle
      hooks-bridge.ts        # maps SDK hook inputs ↔ rex HookEventBus/PermissionManager
```

Responsibilities:
- Start/stop/restart a Claude Code subprocess per project.
- Maintain a per-project **async input queue** (Agents SDK supports `prompt` as an AsyncIterable).
- Forward hook events into CP for:
  - progress (`PreToolUse`, `PostToolUse`, `Notification`)
  - completion (`Stop`, `SubagentStop`, `SessionEnd`)
  - permission gating (`PermissionRequest` or `PreToolUse`-based gating)

Non-goals for the first cut:
- multi-process distribution (keep it in-proc with CP)
- replacing Claude Code with raw API agents (this backend still runs Claude Code)

---

## 5) Agents SDK session model (per project)

Each project gets exactly one long-lived `AgentSession`:

- owns the SDK `query({ prompt: AsyncIterable, options })` iterator
- accepts user prompts via `queue.push(...)`
- streams outputs and hook callbacks back into CP

### Correlation with Rex runs

Rex already enforces **one active run per project**, so correlation is simple:
- “current active run for `projectId`” receives all hook events until `Stop`/`SessionEnd`

If we later allow multi-inflight, we’ll need explicit correlation (e.g. tagging prompts with a run
token and matching it in hooks/messages).

---

## 6) Permission architecture (agents-sdk path)

Preferred approach: use Agents SDK hooks to intercept **Claude Code’s permission lifecycle** and
delegate the decision to the existing `PermissionManager`.

Flow:
1. Claude Code requests permission (SDK hook callback receives `tool_name`, `tool_input`, etc.)
2. CP renders an approve/deny frame (existing behavior)
3. User clicks → gateway sends `gateway.action`
4. `PermissionManager` resolves
5. agents-sdk hook returns `allow`/`block` to Claude Code

Notes:
- Preserve `ProjectConfig.permissionPolicy.alwaysAllowTools` as the primary policy source.
- The tmux backend continues to use `rex-hook` + `/hooks/permission`.

---

## 7) Hook + progress architecture (agents-sdk path)

For parity with the current UI:
- On `PreToolUse`: update the run progress line (tool summary)
- On `PostToolUse`: append to `toolHistory` and mark progress as done
- On `Notification`: show status messages
- On `Stop`/`SessionEnd`: finalize the run

Optional improvement (Agents SDK makes this easy):
- Stream assistant text incrementally as `RenderFrame.phase = 'progress'` updates, instead of only
  reading the transcript at the end.

---

## 8) Claude Code settings + hook duplication

When using Agents SDK hooks, we must avoid running **both**:
- project `.claude/settings.json` shell hooks (which spawn `rex-hook`), **and**
- Agents SDK programmatic hooks (which would emit the same events)

Recommended policy:
- agents-sdk backend runs with `settingSources` that **exclude** project hook commands (or runs in a
  Rex-managed working directory that does not contain `.claude/settings.json`)
- tmux backend continues to rely on `.claude/settings.json` (or user/global settings)

If we need to preserve other Claude Code settings while ignoring hooks, add an explicit Rex-side
“settings overlay” strategy (copy/merge settings but drop `hooks`).

---

## 9) Configuration knobs (proposed)

Global (CP process):
- `REX_SESSION_BACKEND=tmux-claude|agents-sdk|mock` (default remains tmux-claude)
- `ANTHROPIC_API_KEY=...` (optional for Agents SDK / Claude Code subprocess auth - we will use Claude Code internal Oauth for the initial implementation)

Agents SDK backend:
- `REX_AGENT_SDK_MODEL=opus|sonnet|haiku|inherit` (default opus)
- `REX_AGENT_SDK_ALLOWED_TOOLS=Read,Write,Edit,Bash,...` (comma-separated, default unset/allow all)
- `REX_AGENT_SDK_SETTING_SOURCES=project,local,user` (comma-separated; default should avoid hooks)

Per-project overrides should live in `ProjectConfig.sessionBackend`.

---

## 10) Migration plan

### Phase 0: architecture groundwork
- Introduce backend-agnostic `ProjectConfig.sessionBackend`
- Add `SessionBackendRouter`
- Add `HookEventBus` to unify tmux HTTP hooks + in-proc hooks

### Phase 1: bring up agents-sdk backend with parity
- Implement `@rex/session-agents-sdk` with:
  - `ensureStarted`, `restart`, `status`, `sendUserPrompt`
  - hook forwarding for progress/completion
  - permission gating via `PermissionManager`

### Phase 2: remove `rex-hook` dependency for agents-sdk
- Stop requiring `.claude/settings.json` hooks for agents-sdk projects
- Keep `hooks-bin` only for tmux backend (and for manual Claude Code usage)
- Add npx project switch-session command to switch session backends.  This command should insure we aren't doubling up on hooks.

### Phase 3: UX improvements powered by Agents SDK
- Stream assistant output (partial renders - future enhancement)
- Better status (pid, last message time, cost/duration from SDK “result” messages)

---

## References

- Agents SDK overview: https://platform.claude.com/docs/en/agent-sdk/overview.md
- Local examples: `~/tools/claude-agent-sdk-demos`

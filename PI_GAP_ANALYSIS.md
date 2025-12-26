# PI Gap Analysis: session-pi vs pi-mono (runtime + control-plane)

## Scope and sources
Reviewed:
- Rex session backend: `packages/session-pi/src/pi-session.ts`, `packages/session-pi/src/pi-backend.ts`
- Rex config/types/UI: `packages/shared/src/types.ts`, `packages/control-plane/src/index.ts`, `packages/control-plane/src/registry.ts`, `packages/admin-ui/src/types/api.ts`
- pi-mono coding-agent: `~/tools/pi-mono/packages/coding-agent/src/core/sdk.ts`, `settings-manager.ts`, `session-manager.ts`, `system-prompt.ts`, `model-registry.ts`, `auth-storage.ts`, `core/hooks/*`, `core/tools/*`, `cli/args.ts`
- pi-mono agent core: `~/tools/pi-mono/packages/agent/src/agent.ts`, `transports/*`, `types.ts`
- pi-mono ai: `~/tools/pi-mono/packages/ai/src/types.ts`

Goal: compare **what pi supports** vs **what session-pi exposes**, including *runtime control* for a control‑plane out‑of‑band agent.

---

## 1) What session-pi exposes today (Rex side)

### 1.1 Config inputs reachable from control-plane
**ProjectConfig.sessionBackend (kind: `pi`)** exposes only:
- `model?: string`
- `provider?: string`
- `thinkingLevel?: 'none' | 'low' | 'medium' | 'high'`
- `additionalTools?: string[]` (file paths)
- `persistSessions?: boolean`

**Control-plane defaults** via env (PiSessionBackendOptions):
- `REX_PI_MODEL`
- `REX_PI_PROVIDER`
- `REX_PI_THINKING_LEVEL`
- `stateDir` (used for per-session state directory)

**SessionRecord backend overrides** used implicitly:
- `session.backend.sessionPath` becomes `customSessionPath`
- `session.sessionId` becomes `customSessionId`

### 1.2 Derived/implicit values
- `cwd` is always the project root (`ProjectConfig.rootDir`).
- `SessionManager` is only `create()` or `inMemory()`.
- Model resolution is via `findModel(provider, model)`.
- Tools are the default coding tools + optional `additionalTools` paths.

### 1.3 Behavioral limitations in session-pi
- **Permission gating:** tools execute before Rex can block them. Hooks are emitted only *after* tool execution.
- **Thinking levels:** only `none|low|medium|high` are accepted (mapped to `off|low|medium|high`). Missing `minimal` and `xhigh`.
- **Attachments:** Rex attachments are flattened to a text list, not passed as image/doc content blocks.
- **Session lifecycle:** no resume/continue/open/branch/switch/export options; only new sessions via `SessionManager.create()` or in-memory.
- **Hooks/skills/system prompt/slash commands/settings:** not configurable from control-plane; defaults are purely file-based on disk.

### 1.4 Runtime control limitations (critical)
Session-pi is **static** after session start. There is no control-plane mechanism to:
- Intercept or mutate **system prompts** at runtime.
- Patch tools/hooks/skills/commands without a restart.
- Inspect current prompt composition (context + skills + custom prompt) to reason about modifications.
- Inject or transform user/assistant messages before they reach pi.
- Change model, temperature, maxTokens, or reasoning effort mid-session.
- Pause/cancel/retry/compact via explicit control-plane actions.

---

## 2) Full configuration surface in pi-mono (coding-agent / agent / ai)

### 2.1 `createAgentSession()` options (coding-agent SDK)
Configurable in code, but *not* surfaced by session-pi today:
- **Directories:** `cwd`, `agentDir`
- **Model selection:** `model`, `thinkingLevel`, `scopedModels`
- **System prompt:** `systemPrompt` (string or function)
- **Tools:** `tools`, `customTools`, `additionalCustomToolPaths`
- **Hooks:** `hooks`, `additionalHookPaths`
- **Skills:** `skills`
- **Context files:** `contextFiles` (AGENTS.md/CLAUDE.md chain)
- **Slash commands:** `slashCommands`
- **Session manager:** `sessionManager` (create/open/continue/inMemory)
- **Settings manager:** `settingsManager` (file-backed or in-memory overrides)

### 2.2 SettingsManager fields (global + project settings)
Settings are loaded from `<agentDir>/settings.json` and `<cwd>/.pi/settings.json` and merged.
Key fields:
- `defaultProvider`, `defaultModel`, `defaultThinkingLevel`
- `queueMode` (`all` | `one-at-a-time`)
- `theme`, `hideThinkingBlock`, `shellPath`, `collapseChangelog`
- `hooks` (paths), `hookTimeout`
- `customTools` (paths)
- `compaction` settings (`enabled`, `reserveTokens`, `keepRecentTokens`)
- `retry` settings (`enabled`, `maxRetries`, `baseDelayMs`)
- `skills` settings (enable/disable, source toggles, include/exclude globs, custom dirs)
- `terminal.showImages`

### 2.3 Model registry + auth storage
- `models.json` supports custom providers/models with `baseUrl`, `headers`, `compat`, `apiKey` per provider.
- `auth.json` stores API keys and OAuth credentials.

### 2.4 SessionManager capabilities
- Create, open a specific session file, continue most-recent, in-memory.
- Session listing (metadata), export to HTML.
- Branching and switching (via slash commands).

### 2.5 Hooks system
- Rich hook events; can block tool execution and run before compaction.

### 2.6 Agent + transport controls
- `queueMode`, `messageTransformer`, `ProviderTransport` vs `AppTransport`.

### 2.7 Provider / stream options (pi-ai)
- Common: `temperature`, `maxTokens`, `reasoning` effort.

---

## 3) Gap analysis (what pi can do vs what session-pi exposes)

### Key
- **Supported by pi**: available in pi-mono SDK or settings system.
- **Exposed in session-pi**: directly configurable via Rex config/control-plane today.

| Category | Supported by pi | Exposed in session-pi today | Gap / Notes |
| --- | --- | --- | --- |
| **Model selection** | Provider + model ID; defaults via settings; scoped cycling models | Provider + model string; env defaults | Missing scoped model sets and model registry controls. |
| **Thinking levels** | `off|minimal|low|medium|high|xhigh` | `none|low|medium|high` | Missing `minimal` + `xhigh`. |
| **Temperature / maxTokens / reasoning effort** | Yes | No | Not configurable. |
| **Custom provider models** | `models.json` | No | No CP-managed model registry. |
| **API keys / OAuth** | `auth.json`, OAuth | No | CP cannot manage credentials. |
| **System prompt** | Replace/append/transform | No | No runtime intercept/patch or prompt inspection. |
| **Context files** | AGENTS.md/CLAUDE.md chain; overrideable | No | CP cannot inject or override. |
| **Skills** | Enable/disable, include/exclude, custom dirs | No | CP cannot control skills discovery. |
| **Hooks** | Discovery + custom hooks, timeout; can block tools | No | CP cannot control hook list or provide policy hooks. |
| **Tools (built-in selection)** | Select built-ins | Default only + `additionalTools` | No way to restrict built-ins. |
| **Custom tools** | Inline or discover | Only `additionalTools` | No explicit tool list. |
| **Slash commands** | Discover or override | No | Not configurable. |
| **Session persistence** | Create/open/continue/in-memory | `persistSessions` + `customSessionPath` | No resume/open/branch/export. |
| **Compaction** | Auto/manual, settings | No | No CP control. |
| **Auto-retry** | Settings + runtime events | No | No CP control. |
| **Queue mode** | `all` vs `one-at-a-time` | No | Not configurable. |
| **Transport** | Provider vs App | Provider only | No CP control. |
| **Attachments** | Structured images/docs | Flattened text list | Not parity. |
| **Runtime prompt manipulation** | Possible via `systemPrompt` function and message transformer | No | Missing out-of-band control plane interception. |
| **Runtime session control** | Abort/compact/branch/switch in SDK | No | CP cannot control session execution at runtime. |

---

## 4) Summary of parity blockers
1) **Static-only config surface**: no runtime interception or mutation of prompt/behavior.
2) **Config breadth**: most SDK + settings capabilities are not exposed.
3) **Credentials/models**: no CP-managed auth or model registry.
4) **Hooks/skills/tools**: no CP-managed discovery or overrides; cannot enforce or disable.
5) **Session lifecycle**: no resume/branch/export controls.
6) **Permissions**: tool execution cannot be gated by Rex today.
7) **Attachments**: images/docs reduced to text.

This blocks the requirement to “fully manipulate the agent harness from control-panel,” especially for **dynamic, runtime control**.

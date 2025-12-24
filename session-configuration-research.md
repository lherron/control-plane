# Pi createAgentSession configuration research

## Scope
This doc enumerates the full set of `createAgentSession()` configuration options in pi-coding-agent,
notes how settings are stored/merged via `SettingsManager`, and proposes a plan to make all of
those options configurable from the Rex control-plane.

Primary references used:
- Local pi-mono checkout: `~/tools/pi-mono/packages/coding-agent/`
- SDK docs: `packages/coding-agent/docs/sdk.md`
- Source: `packages/coding-agent/src/core/sdk.ts`, `settings-manager.ts`, `session-manager.ts`

---

## Exhaustive list: createAgentSession options

**Type:** `CreateAgentSessionOptions` in `packages/coding-agent/src/core/sdk.ts`

Below is a complete list of supported fields, with default behavior and notes from the SDK:

### Directories
- `cwd?: string`
	- Default: `process.cwd()`
	- Used for project-local discovery: hooks, tools, skills, slash commands, AGENTS.md, and
	  session naming.
- `agentDir?: string`
	- Default: `getAgentDir()` (usually `~/.pi/agent`, overridable via env)
	- Used for global discovery + settings/models/oauth + sessions.

### Model selection
- `model?: Model`
	- If omitted, selection order is: restore from session (if any) → settings default → first
	  available model with a valid API key.
- `thinkingLevel?: ThinkingLevel`
	- If omitted, tries to restore from session; otherwise uses settings default; then clamped
	  to model capabilities (non-reasoning models force `off`).
- `scopedModels?: Array<{ model: Model; thinkingLevel: ThinkingLevel }>`
	- Available models for cycling (e.g., Ctrl+P in interactive mode).

### API keys
- `getApiKey?: (model: Model) => Promise<string | undefined>`
	- Default: `defaultGetApiKey()` (checks models.json, OAuth, env vars). Used by provider
	  transport when the model is called.

### System prompt
- `systemPrompt?: string | ((defaultPrompt: string) => string)`
	- If omitted: uses `buildSystemPrompt()` from skills + context files.
	- If string: replaces prompt entirely.
	- If function: receives default prompt and returns modified prompt.

### Tools
- `tools?: Tool[]`
	- Default: `createCodingTools(cwd)` (read, bash, edit, write).
	- If provided alongside a non-default `cwd`, tools should be created via factories
	  (`createReadTool`, `createBashTool`, etc.) so path resolution matches `cwd`.
- `customTools?: Array<{ path?: string; tool: CustomAgentTool }>`
	- If provided, *replaces* discovery. Each tool can be inline or associated with a path.
- `additionalCustomToolPaths?: string[]`
	- Extra tool paths merged with discovered tool paths. (Discovery still happens.)

### Hooks
- `hooks?: Array<{ path?: string; factory: HookFactory }>`
	- If provided, *replaces* discovery. Empty array disables all hooks.
- `additionalHookPaths?: string[]`
	- Extra hook paths merged with discovered hook paths. (Discovery still happens.)

### Skills and context
- `skills?: Skill[]`
	- Default: `discoverSkills(cwd, agentDir, settingsManager.getSkillsSettings())`.
	- Empty array disables skills.
- `contextFiles?: Array<{ path: string; content: string }>`
	- Default: `discoverContextFiles(cwd, agentDir)` (AGENTS.md walking up from cwd plus
	  global agentDir AGENTS.md).
- `slashCommands?: FileSlashCommand[]`
	- Default: `discoverSlashCommands(cwd, agentDir)` from `.pi/commands` and `agentDir/commands`.

### Session + settings managers
- `sessionManager?: SessionManager`
	- Default: `SessionManager.create(cwd, agentDir)` (persistent JSONL sessions under agentDir).
	- Alternative builders: `SessionManager.inMemory()`, `SessionManager.open(path)`,
	  `SessionManager.continueRecent(cwd)`.
- `settingsManager?: SettingsManager`
	- Default: `SettingsManager.create(cwd, agentDir)` (global + project settings merged).
	- Alternative: `SettingsManager.inMemory(overrides)` to avoid file I/O.

---

## Behavior worth mirroring in control-plane

1) **Model selection chain**
	- restore from session → settings defaults → first available model with valid key.
2) **Thinking level chain**
	- restore from session → settings default → clamp to model capabilities.
3) **Tool/hook discovery merge**
	- default discovery uses settings-managed paths, with optional extra paths.
	- explicit `tools` / `hooks` *replace* discovery.
4) **System prompt composition**
	- built from skills + context files; can be replaced or modified by function.
5) **Settings-driven runtime behavior**
	- queue mode, compaction, retry, hook timeout, custom tool paths, hook paths, skills filters,
	  and terminal flags are all driven by SettingsManager.

---

## Pi Settings + SettingsManager (storage + fields)

**Storage + merge behavior** (from `SettingsManager`):
- Global settings: `<agentDir>/settings.json` (default `~/.pi/agent/settings.json`).
- Project settings: `<cwd>/.pi/settings.json`.
- Merge rules: project overrides global; nested objects merge by keys.
- Setters only modify *global* settings file; project settings are read-only.

**Settings schema (current fields + defaults)**

Global fields:
- `lastChangelogVersion?: string`
- `defaultProvider?: string`
- `defaultModel?: string`
- `defaultThinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'`
- `queueMode?: 'all' | 'one-at-a-time'` (default: `one-at-a-time`)
- `theme?: string`
- `hideThinkingBlock?: boolean` (default: `false`)
- `shellPath?: string`
- `collapseChangelog?: boolean` (default: `false`)
- `hooks?: string[]` (paths)
- `hookTimeout?: number` (default: `30000` ms)
- `customTools?: string[]` (paths)

Nested objects:
- `compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number }`
	- defaults: enabled `true`, reserveTokens `16384`, keepRecentTokens `20000`.
- `retry?: { enabled?: boolean; maxRetries?: number; baseDelayMs?: number }`
	- defaults: enabled `true`, maxRetries `3`, baseDelayMs `2000`.
- `skills?: {
		enabled?: boolean;
		enableCodexUser?: boolean;
		enableClaudeUser?: boolean;
		enableClaudeProject?: boolean;
		enablePiUser?: boolean;
		enablePiProject?: boolean;
		customDirectories?: string[];
		ignoredSkills?: string[];
		includeSkills?: string[];
	}`
	- defaults: all enables `true`, arrays empty.
- `terminal?: { showImages?: boolean }` (default: `true`)

**SettingsManager modes**
- `SettingsManager.create(cwd?, agentDir?)`: load + persist to files.
- `SettingsManager.inMemory(settings?)`: no file I/O, purely in-memory.
- `applyOverrides(overrides)`: merge overrides on top of current settings.

---

## Plan: make createAgentSession fully configurable in control-plane

Goal: every SDK option and settings path can be controlled via CP-configurable inputs
(project config, session config, and/or CP defaults), without losing safe defaults.

### Phase 1: Define a complete config surface (types + schema)
1) **Shared types** (`packages/shared/src/types.ts`)
	- Expand `SessionBackendConfig` for `kind: 'pi'` to include a new `piOptions` object that
	  mirrors `CreateAgentSessionOptions`, but JSON-friendly (paths, IDs, enums, booleans).
	- Include `settings` as explicit nested config, not just via `SettingsManager`.
	- Include `session` block for persistence and resume behavior.

2) **Config layering**
	- Define merge order: CP defaults → project config → session record overrides →
	  per-request overrides.
	- For non-serializable SDK options (functions), use explicit config strategies:
		- `systemPrompt`: string + optional `prepend`/`append` fields; or a template string.
		- `getApiKey`: reference to named secret provider (env, vault) rather than inline function.
		- `hooks/customTools`: file paths + allowlist rather than inline factories.

### Phase 2: Implement mapping into session-pi backend
3) **Extend PiSessionConfig** (`packages/session-pi/src/pi-session.ts`)
	- Add fields for all `CreateAgentSessionOptions` equivalents.
	- Normalize to pi SDK types (model lookup, thinking level mapping, etc.).

4) **CreateAgentSession mapping** (`PiSession.start()`)
	- Build `SettingsManager` based on config (`file` vs `memory`, custom `agentDir`, overrides).
	- Build `SessionManager` based on config (`persist`, `open`, `continueRecent`, custom path).
	- Map tools/hooks/skills/context/commands options according to config.
	- Pass through `scopedModels`, `systemPrompt`, `getApiKey` strategy, etc.

5) **Project + session storage** (`packages/session-pi/src/pi-backend.ts`)
	- Resolve config by merging project config + session record overrides.
	- Store any session-specific persistent paths in `SessionRecord.backend.sessionPath`.

### Phase 3: Settings storage strategy
6) **Settings storage modes**
	- **Mode A (pi-default):** use global `~/.pi/agent/settings.json` and `<cwd>/.pi/settings.json`.
	- **Mode B (CP-managed):** relocate `agentDir` under `REX_STATE_DIR/pi/<projectId>` to isolate
	  per-project settings and avoid cross-project bleed.
	- **Mode C (in-memory):** `SettingsManager.inMemory({ ...overrides })` for tests or ephemeral runs.

7) **Expose settings overrides**
	- Allow explicit overrides in project config (compaction, retry, skills filters, queueMode, etc.).
	- Optionally expose a CP admin endpoint to persist global settings if needed.

### Phase 4: Validation, safety, and UX
8) **Validation**
	- Validate paths for hooks/tools/skills to avoid arbitrary FS access.
	- Validate model/provider pairs and thinking level enums.
	- Ensure `tools` + custom `cwd` use factory-built tools where applicable.

9) **Security/permissions**
	- Decide how to handle hooks that can block tools (pre-tool hooks), and whether Rex
	  permission gating should wrap pi tools for parity with agent-sdk.

10) **Tests + docs**
	- Add integration tests in `tests/integration/` for:
		- `SettingsManager` modes
		- session persistence/resume
		- custom hook/tool path loading
		- context/skills disable
	- Update docs and example configs for pi backend options.

---

## Suggested config shape (example)

```json
{
  "sessionBackend": {
    "kind": "pi",
    "piOptions": {
      "cwd": "/repo",
      "agentDir": "/state/pi/agent",
      "model": { "provider": "anthropic", "modelId": "claude-sonnet-4-20250514" },
      "thinkingLevel": "high",
      "scopedModels": [
        { "provider": "anthropic", "modelId": "claude-sonnet-4-20250514", "thinkingLevel": "high" },
        { "provider": "anthropic", "modelId": "claude-haiku-4-20250307", "thinkingLevel": "off" }
      ],
      "systemPrompt": {
        "mode": "append",
        "text": "Always update tests for changes."
      },
      "tools": {
        "preset": "codingTools",
        "additionalCustomToolPaths": ["/opt/rex/tools"]
      },
      "hooks": {
        "additionalHookPaths": ["/opt/rex/hooks"],
        "enabled": true
      },
      "skills": {
        "enabled": true,
        "include": ["rex-*"],
        "ignore": ["browser-*"]
      },
      "contextFiles": { "mode": "discover" },
      "slashCommands": { "mode": "discover" },
      "session": { "persist": true, "continueRecent": true },
      "settings": {
        "mode": "file",
        "overrides": { "retry": { "enabled": true, "maxRetries": 5 } }
      },
      "apiKeyStrategy": { "mode": "default" }
    }
  }
}
```

---

## Gaps / open questions
- Do we want CP to own `agentDir` and `settings.json`, or let pi use its defaults?
- Should CP expose a function-like systemPrompt modifier, or only allow string/prefix/append?
- Do we need a mechanism to allow inline custom tools/hooks, or file-path-only for safety?
- How should we map Rex permission gating to pi tool execution (pre-tool hook vs wrapper)?


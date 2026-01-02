# Rex Split Spec (Control-Plane Repo)

Date: 2026-01-02
Owner: control-plane
Status: Draft

## Goal
Split Rex into a standalone repo that owns **rex-only content + composition** (personas, prompt segments,
rex-owned skills/tools/hooks), while this repo becomes the **control-plane runtime + gateways**.

Control-plane remains canonical for CP-managed skills/tools/hooks (catalogs, admin APIs, persistence).
The rex repo is loaded at runtime via a shim and provides **ephemeral prompt/code injections** that are
used only for the `rex` project.

---

## Decisions

### 1) Repo naming
- **Rename this repo to:** `rex-control-plane`
- **Local dir:** `/Users/lherron/projects/rex-control-plane`
- **Rex content repo:** `rex` (takes over `/Users/lherron/projects/rex`)

Rationale: this repo is the runtime system (control-plane + gateways). Post-split, “rex” refers to content/composition, so the current repo name becomes ambiguous.

### 2) Ownership of session creation + persona loading
- **Control-plane repo owns session creation** (pi-session / agent-sdk), run lifecycle, queues, gateway plumbing, logging, backfill, and all persistence (projects/bindings, catalogs, recordings, WRKQ integration).
- **Rex repo owns rex-only composition** (personas, prompt segments, rex-owned skills/tools/hooks) and exposes a shim that returns ephemeral injections used only for rex runs.
- **CP is canonical:** the rex repo does **not** write to CP catalogs and is **not** the source of truth for other CP projects.

Rationale: session lifecycle is operational infrastructure; Rex is content + composition. This keeps Rex portable and avoids coupling content to a single session backend.

### 3) Shim name + interface
- **Shim name:** `SidecarShim` (not “RexShim”).
- **Shim must include `name` attribute.**
- **Shim load failure hard-fails startup.**
- The *loader* is not called “sidecar”; “sidecar” stays as the triage/responder concept.
- The shim is only used for rex-only runs (default `projectId=rex`).

### 4) Sidecar + master/blaster naming
- Keep **“sidecar”** as the triage/responder concept.
- Use **`triage-master`** (sidecar decision-maker/responder) and **`agent-blaster`** (full agent session) in API/type naming.
- Keep **“master/blaster”** as a doc-level metaphor only (avoid bare `master`/`blaster` identifiers).
- Sidecar responses should use a neutral identity: **Dispatch**.

### 5) Canonical state directory
- **CP home:** `~/.control-plane`
- **Default layout:**
  - **State:** `~/.control-plane/state`
  - **Logs:** `~/.control-plane/logs`
  - **WRKQ DB:** `~/.control-plane/projects-wrkq.db`
- Override paths with `CP_STATE_DIR`, `CP_LOG_DIR`, and `CP_WRKQ_DB_PATH`.

### 6) Environment variables
- **Move everything to `CP_*` now** (rip the bandaid).
- **Remove all `REX_*` env vars** (no compatibility layer).

Initial mapping (non-exhaustive):
- `REX_TOKEN` → `CP_TOKEN`
- `REX_CP_HOST` / `REX_CP_PORT` → `CP_HOST` / `CP_PORT`
- `REX_CP_URL` / `REX_CP_WS_URL` → `CP_URL` / `CP_WS_URL`
- `REX_STATE_DIR` / `REX_LOG_DIR` → `CP_STATE_DIR` / `CP_LOG_DIR`
- `REX_WRKQ_DB_PATH` → `CP_WRKQ_DB_PATH`

Notes:
- Existing non-`REX_*` env vars may remain (e.g. `ASP_*` for agent-spaces), but control-plane-owned knobs
  should standardize on `CP_*` going forward.

---

## Architecture Overview

### Component architecture

```
┌────────────────────────────────────────────┐
│            REX CONTROL-PLANE              │
│  (this repo: runtime + infra + gateways)  │
├──────────────┬────────────────────────────┤
│ Gateways     │ Session Backends           │
│ (Discord/TUI)│ (pi-session/agent-sdk)     │
└──────┬───────┴───────────────┬────────────┘
       │                       │
       ▼                       ▼
   Input Router          Session Factory
       │                       │
       └──────────┬────────────┘
                  ▼
            Shim Host/Loader
                  │
                  ▼
         SidecarShim (rex repo)
```

### Data flow (user → blaster → back)

```
User → Gateway → Control-Plane → Input Router
                      │
                      ├─► Triage-master (light response?) → Gateway → User
                      │
                      └─► Shim Host → SidecarShim.resolveProject()
                                   → rex personas + prompt/code injections
                                   → Session Factory (pi/agent-sdk)
                                   → Run Queue → Agent Output
                                   → Gateway → User
```

---

## SidecarShim Interface (proposed)

```ts
export interface SidecarShim {
	name: string; // required identifier (e.g., "rex")
	version?: string;

	init?(ctx: ShimContext): Promise<void>;
	resolveProject(req: ResolveProjectRequest): Promise<ResolveProjectResult>;

	dispose?(): Promise<void>;
}

export interface ShimContext {
	cp: {
		stateDir: string;
		logDir: string;
		version?: string;
	};
}

export interface ResolveProjectRequest {
	projectId: string;
	/** Current process env (post-CP config normalization) for project-aware decisions. */
	env: Record<string, string>;
}

export interface ShimSkill {
	name: string;
	description: string;
	markdown: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

export interface ShimHook {
	name: string;
	events: string[];
	typescript: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

export interface ShimTool {
	name: string;
	description: string;
	schema: Record<string, unknown>;
	typescript: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

export interface ShimPromptPatch {
	type: 'append' | 'prepend' | 'replace' | 'section-replace' | 'regex';
	target?: 'basePrompt' | 'contextFiles' | 'skills' | 'composedPrompt' | 'userPrompt';
	content?: string;
	pattern?: string;
	replacement?: string;
	section?: string;
	scope?: 'run' | 'session';
	ttlMs?: number;
}

export interface ResolveProjectResult {
	/** Optional persona overrides for rex-only runs. */
	personas?: { triageMaster?: Persona; agentBlaster?: Persona };
	/** Optional triage config overrides for rex-only runs. */
	triage?: {
		enabled: boolean;
		mode: 'rules' | 'llm' | 'hybrid';
		triageModel?: string;
		alwaysHandlePatterns?: string[];
		neverHandlePatterns?: string[];
		triageMaster?: {
			model?: string;
			provider?: string;
			maxTokens?: number;
		};
	};
	/**
	 * Rex-only code that is applied only to rex runs.
	 * This is NOT written to CP catalogs.
	 */
	code?: {
		skills?: ShimSkill[];
		hooks?: ShimHook[];
		tools?: ShimTool[];
	};
	/** Prompt-level composition for rex runs (memories, guardrails, etc). */
	promptPatches?: ShimPromptPatch[];
	/** Extra env vars to pass down to session backends for rex runs. */
	envPatch?: Record<string, string>;
}
```

Notes:
- `resolveProject()` is the primary entry: return the full prompt payload and triage config.
- CP is responsible for hashing/IDs/validation when converting `code` + `promptPatches` into internal
  catalogs/injections.
- Result types should live in a shared package to avoid drift (recommend: `@lherron/shared`).

---

## Rex Repo Structure (proposed)

```
rex/
  packages/
    shim/
      src/
        index.ts            # SidecarShim implementation + loader entry
        manifest.ts         # name/version/exported metadata
    personas/
      src/                  # persona assembly + templates
    skills/
      src/                  # skill registry + build
    tools/
      src/
    hooks/
      src/
    memories/
      src/
    runtime/
      src/                  # composition utilities (no session lifecycle)
  spaces/
    default/                # optional curated space bundles
  docs/
  scripts/
  README.md
```

Notes:
- `skills/`, `tools/`, `hooks/`, and `memories/` are rex-owned and are injected only for rex runs (not persisted to CP catalogs).

---

## Shim Loader Design (control-plane side)

### Loader behavior
- Resolve shim by one of:
  - `CP_REX_SHIM_PATH` (absolute path, local dev)
  - `CP_REX_SHIM_PACKAGE` (package name, e.g. `@lherron/rex-shim`)
- Use shim only when `projectId` matches `CP_REX_PROJECT_ID` (default: `rex`).
- Cache shim instance per process with hot-reload in dev (optional).
- If shim cannot be loaded, **hard-fail startup**.

### Loader contract
- Must return a `SidecarShim`.
- The shim `name` is used for audit and logging.
- `CP_REX_SHIM_PATH` must point at a loadable JS module (not raw TypeScript).
- Recommend exporting the shim as the module default export (`export default shim`).

---

## Migration Plan

### Phase 1 (shim + breaking rename)
- Add SidecarShim loader to control-plane and require it at startup.
- Move env vars to `CP_*` and delete `REX_*`.
- Move state/log/WRKQ DB from `~/.rex` to `~/.control-plane`.
  - `~/.rex/state` → `~/.control-plane/state`
  - `~/.rex/logs` → `~/.control-plane/logs`
  - `~/.rex/projects-wrkq.db` → `~/.control-plane/projects-wrkq.db`
- Keep `/rex` commands (branding) unless/until renamed separately.

### Phase 2 (repo rename)
- Rename GH repo to `rex-control-plane`.
- Rename local dir to `/Users/lherron/projects/rex-control-plane`.
- Update docs + tooling references to new repo name.

### Phase 3 (extract rex repo)
- Create the standalone `rex` repo (content/composition).
- Implement the rex-side `SidecarShim` and publish/install it for control-plane.

---

## Rename Sweep (high-level hotspots)

### Env vars + default paths
- `packages/control-plane/src/config.ts`
- `scripts/pi-direct.mjs`
- `scripts/rex-log-viewer.js`
- `README.md`
- plus a full sweep for `process.env.REX_` / `REX_` usage across `packages/`, `scripts/`, `tests/`, and `docs/`.

### API headers + tokens
- `x-rex-token` → `x-cp-token` in:
  - `packages/control-plane/src/admin-router.ts`
  - `packages/control-plane/src/media-router.ts`
  - tests + admin UI

### CLI/binaries/commands
- `rex-hook` (`packages/hooks-bin`)
- `rex-gateway-terminal` (`packages/gateway-terminal`)
- `/rex` command handling (gateway terminal)

### Docs & branding
- `README.md`, `docs/*`, onboarding + specs
- `docs/SIDECAR_REWORK.md` (master/blaster model)
- `docs/REX_GW_OVERVIEW.md`, `docs/PI_PARITY_INPROCESS.md`

### Admin UI storage keys
- `rex-admin-token`, `rex-admin-theme`

### Misc defaults
- Discord defaults: `scripts/virtu-send.sh` (#rex)
- fixtures: `tests/helpers/consul.js`

---

## Open Questions (explicitly deferred)
- Should we require `CP_REX_SHIM_PATH`/`CP_REX_SHIM_PACKAGE` explicitly, or default to `@lherron/rex-shim`?
- Should `CP_REX_PROJECT_ID` exist, or should `rex` be hard-coded?
- Multi-shim support may be revisited if/when a second content repo exists.

---

## Success Criteria
- Control-plane can run with rex as a separate repo without tight coupling.
- Rex can evolve content + composition without touching session runtime.
- Control-plane boots with shim required (hard-fail on load error).
- All runtime config is `CP_*` (no `REX_*` env vars).
- Default local state lives under `~/.control-plane`.

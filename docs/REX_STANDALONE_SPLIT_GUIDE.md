# Rex Standalone Split Guide (Core + Shim)

This guide defines the split plan for a standalone rex repo and the shim interface that keeps this
repo compatible. It also documents naming decisions and rename hotspots for sidecar/master/blaster
and the canonical WRKQ DB.

## Goals

- Extract rex core (control plane, gateways, hooks, sessions, sidecar) into a standalone repo.
- Keep this repo working with a thin shim that adapts config, env vars, and entrypoints.
- Make naming clearer without forcing immediate large-scale renames.

## What Moves vs Stays

### Moves to standalone rex repo

- `packages/shared`
- `packages/protocol`
- `packages/control-plane`
- `packages/gateway-core`
- `packages/gateway-discord`
- `packages/gateway-terminal`
- `packages/hooks-runtime`
- `packages/hooks-bin`
- `packages/session-agent-sdk`
- `packages/session-pi`
- `packages/sidecar`
- `packages/cli`

### Stays in this repo

- `packages/admin-ui`
- `packages/text-viewer`
- `packages/agent-spaces`, `packages/asp-cli`, `packages/spaces-*`
- docs, plans, tests, and tooling that are not part of core runtime

## Shim Interface (this repo)

Create a tiny shim package that is the only place this repo talks to the standalone rex core. The
shim should normalize naming and env vars, then delegate to the external packages.

Recommended package location: `packages/rex-shim` (or `packages/rex-compat`).

### Shim API shape

```ts
export type RexShimConfig = {
	controlPlane?: ControlPlaneShimConfig;
	gateways?: {
		discord?: DiscordGatewayShimConfig;
		terminal?: TerminalGatewayShimConfig;
	};
	hooks?: HooksShimConfig;
	wrkq?: WrkqShimConfig;
};

export type ControlPlaneShimConfig = {
	stateDir?: string;
	token?: string;
	cpHost?: string;
	cpPort?: number;
	wrkqDbPath?: string; // see naming notes below
	// sidecar/master/blaster naming handled in shim
};

export type DiscordGatewayShimConfig = {
	gatewayId?: string;
	cpWsUrl?: string;
	masterToken?: string;
	blasterToken?: string;
	legacyToken?: string;
};

export type HooksShimConfig = {
	cpUrl?: string;
	eventTimeoutMs?: number;
	permissionTimeoutMs?: number;
};

export type WrkqShimConfig = {
	dbPath?: string;
	projectRoot?: string;
	actor?: string;
};

export type RexShim = {
	loadEnv(): void;
	startControlPlane(config?: ControlPlaneShimConfig): Promise<{ close(): Promise<void> }>;
	startDiscordGateway(config?: DiscordGatewayShimConfig): Promise<{ close(): Promise<void> }>;
	startTerminalGateway(config?: TerminalGatewayShimConfig): Promise<{ close(): Promise<void> }>;
	runHooks(config?: HooksShimConfig): Promise<void>;
};
```

### Shim responsibilities

- Load `.env.local` from this repo (mirrors current CLI behavior).
- Translate naming (see below) into the standalone rex core config shape.
- Provide stable, minimal entrypoints so `just up`, test scripts, and local tooling remain unchanged.
- Avoid re-exporting everything; keep to a small surface area.

## Naming Decisions (Sidecar / Master / Blaster / Canonical DB)

### Assessment

- **Sidecar** currently acts as a preprocessing router + responder, not an optional sidecar process.
- **Master/Blaster** names are fun but obscure to new users and show up in env vars, logs, and UI.
- **Canonical DB** is accurate but overused in user-facing docs; some places really mean "primary" or
  "shared" WRKQ DB.

### Decision

- Keep internal code identifiers for now (avoid a massive refactor during the repo split).
- Expose clearer names at the shim boundary and in new standalone docs.
- Add a compatibility map in the shim so existing env vars/config still work.

### Compatibility map (shim)

- `sidecar` (config) -> `router` (public docs term)
- `master` -> `router` (public docs term)
- `blaster` -> `agent` (public docs term)
- `canonical WRKQ DB` -> `primary/shared WRKQ DB` (public docs term)

The shim should accept either name and normalize to existing internal names so runtime behavior does
not change. Example: if users pass `routerToken`, map to `masterToken` internally.

## Rename Hotspots (Files to Update Later)

This list is the primary rename inventory once the split is underway. It is not a request to rename
now; it is to keep the scope concrete.

### Sidecar / Master / Blaster

- Docs + onboarding
	- `README.md`
	- `CLAUDE.md`
	- `docs/SIDECAR_REWORK.md`
	- `docs/SIDECAR_REWORK_PLAN.md`
	- `docs/MASTER_UPGRADE.md`
	- `docs/MASTER_UPGRADE_PLAN.md`
	- `docs/MASTER_BRAINS_SPEC.md`
- Config and schemas
	- `packages/shared/src/types.ts` (sidecar config, master/blaster persona)
	- `packages/shared/src/schemas/*.ts`
	- `packages/control-plane/src/admin-router.ts`
- Runtime routing/logging
	- `packages/control-plane/src/input-router.ts`
	- `packages/control-plane/src/master-router.ts`
	- `packages/control-plane/src/index.ts`
	- `packages/sidecar/src/master/*`
- Gateway rendering and actions
	- `packages/gateway-discord/src/index.ts`
	- `packages/gateway-discord/src/render.ts`
	- `tests/integration/gateway-discord-render.test.js`

### Canonical WRKQ DB

- Control plane
	- `packages/control-plane/src/index.ts` (health check wording)
	- `packages/control-plane/src/services/wrkq-utils.ts` (getCanonicalWrkqDbPath)
	- `packages/control-plane/src/wrkq-router.ts`
- Docs and plans
	- `WRKQ-USAGE.md`
	- `docs/specs/CP_TASK_DB_INVERSION.md`
	- `docs/plans/CP_TASK_DB_MIGRATION_RUNBOOK.md`
	- `docs/plans/CP_TASKS_API_TEST_PLAN.md`

### Env vars

- `DISCORD_MASTER_TOKEN`, `DISCORD_BLASTER_TOKEN`, `DISCORD_TOKEN` (docs + gateway startup)
- `REX_WRKQ_DB_PATH`, `WRKQ_DB_PATH` (control plane + docs)

## Standalone Repo Guidance

### 1. Repo layout

Use the same package names and paths to keep existing imports working. Publish packages from the
new repo and consume them here as regular dependencies.

```
rex-core/
  packages/
    shared/
    protocol/
    control-plane/
    gateway-core/
    gateway-discord/
    gateway-terminal/
    hooks-runtime/
    hooks-bin/
    session-agent-sdk/
    session-pi/
    sidecar/
    cli/
```

### 2. Entry points

- Keep CLI binaries in the standalone repo (`packages/control-plane/src/index.ts` and
  `packages/hooks-bin/src/index.ts`).
- Add small programmatic factories to each runtime package so the shim can start/stop services
  without shelling out.

### 3. Versioning and publishing

- Publish packages under the existing scopes (`@lherron/*`) to avoid import churn.
- This repo depends on those packages and removes the local copies.

### 4. Shim adoption order

1. Add `packages/rex-shim` that wraps current in-repo packages.
2. Swap this repo to import from the shim instead of direct packages.
3. Extract packages to the standalone repo.
4. Update shim to import from external packages.

This order keeps this repo stable while the split happens incrementally.

## Notes on Canonical DB Terminology

Keep `REX_WRKQ_DB_PATH` and `WRKQ_DB_PATH` for backwards compatibility. In new docs (standalone
repo), prefer "primary WRKQ DB" or "shared WRKQ DB" to avoid confusion with data-structure
"canonical" in other parts of rex (sessions, bindings).

# Rex Split Implementation Plan

Date: 2026-01-01
Based on: REX_SPLIT_SPEC.md
Status: Planning

---

## Overview

This plan implements the split of Rex into two repositories:
- **rex-control-plane**: Runtime, gateways, session lifecycle, persistence (this repo, renamed)
- **rex**: Content + composition (personas, skills, hooks, tools) (new standalone repo)

---

## Phase 1: Shim Infrastructure + Breaking Renames

### 1.1 Create Shim Types in @lherron/shared

**Files to create/modify:**
- `packages/shared/src/shim/types.ts` - Core shim interfaces
- `packages/shared/src/shim/index.ts` - Barrel export
- `packages/shared/src/index.ts` - Add shim exports

**Types to define:**
```typescript
// SidecarShim interface
// ShimContext
// ResolveProjectRequest
// ResolveProjectResult
// ShimSkill, ShimHook, ShimTool, ShimPromptPatch
```

**Acceptance criteria:**
- [ ] All types from spec are defined
- [ ] Types are exported from @lherron/shared
- [ ] No circular dependencies introduced

---

### 1.2 Implement Shim Loader in Control-Plane

**Files to create:**
- `packages/control-plane/src/shim/loader.ts` - Shim loading logic
- `packages/control-plane/src/shim/index.ts` - Barrel export

**Loader behavior:**
1. Check `CP_REX_SHIM_PATH` (absolute path for local dev)
2. Fall back to `CP_REX_SHIM_PACKAGE` (npm package)
3. Validate shim has required `name` attribute
4. Cache shim instance per process
5. **Hard-fail startup** if shim cannot be loaded

**Environment variables:**
| Variable | Purpose | Default |
|----------|---------|---------|
| `CP_REX_SHIM_PATH` | Absolute path to shim module | none |
| `CP_REX_SHIM_PACKAGE` | Package name | `@lherron/rex-shim` |
| `CP_REX_PROJECT_ID` | Project ID that triggers shim | `rex` |

**Acceptance criteria:**
- [ ] Loader resolves shim from path or package
- [ ] Loader validates `name` attribute exists
- [ ] Startup fails with clear error if shim missing/invalid
- [ ] Shim instance is cached (singleton per process)
- [ ] Optional: hot-reload in dev mode

---

### 1.3 Integrate Shim into Session Factory

**Files to modify:**
- `packages/control-plane/src/session-factory.ts` (or equivalent)
- `packages/control-plane/src/run-queue.ts`

**Integration points:**
1. Before session creation, check if `projectId === CP_REX_PROJECT_ID`
2. If yes, call `shim.resolveProject({ projectId, env })`
3. Apply returned:
   - `personas` → override triage-master/agent-blaster personas
   - `triage` → override triage config
   - `code.skills/hooks/tools` → inject into session
   - `promptPatches` → apply to prompt composition
   - `envPatch` → merge into session environment

**Acceptance criteria:**
- [ ] Shim is consulted for rex project runs only
- [ ] All ResolveProjectResult fields are handled
- [ ] Non-rex projects bypass shim entirely
- [ ] Errors in shim.resolveProject() fail the run gracefully

---

### 1.4 Environment Variable Rename (REX_* → CP_*)

**Full rename mapping:**

| Old (REX_*) | New (CP_*) |
|-------------|------------|
| `REX_TOKEN` | `CP_TOKEN` |
| `REX_CP_HOST` | `CP_HOST` |
| `REX_CP_PORT` | `CP_PORT` |
| `REX_CP_URL` | `CP_URL` |
| `REX_CP_WS_URL` | `CP_WS_URL` |
| `REX_STATE_DIR` | `CP_STATE_DIR` |
| `REX_LOG_DIR` | `CP_LOG_DIR` |
| `REX_WRKQ_DB_PATH` | `CP_WRKQ_DB_PATH` |
| `REX_GATEWAY_ID` | `CP_GATEWAY_ID` |
| `REX_HOOK_EVENT_TIMEOUT_MS` | `CP_HOOK_EVENT_TIMEOUT_MS` |
| `REX_HOOK_PERMISSION_TIMEOUT_MS` | `CP_HOOK_PERMISSION_TIMEOUT_MS` |

**Files requiring updates:**

```
packages/control-plane/src/config.ts
packages/control-plane/src/index.ts
packages/gateway-core/src/client.ts
packages/gateway-discord/src/index.ts
packages/hooks-runtime/src/client.ts
packages/hooks-bin/src/index.ts
packages/cli/src/index.ts
scripts/pi-direct.mjs
scripts/rex-log-viewer.js
scripts/virtu-send.sh
tests/**/*.ts
tests/**/*.js
docs/**/*.md
README.md
CLAUDE.md
Justfile
```

**Acceptance criteria:**
- [ ] All `REX_*` references removed from codebase
- [ ] All `process.env.REX_` usages updated
- [ ] No compatibility shim (clean break)
- [ ] CLAUDE.md and README updated with new vars
- [ ] Justfile commands updated

---

### 1.5 API Header Rename (x-rex-token → x-cp-token)

**Files to modify:**
- `packages/control-plane/src/admin-router.ts`
- `packages/control-plane/src/media-router.ts`
- `packages/control-plane/src/ws-handler.ts` (if applicable)
- `packages/gateway-core/src/client.ts`
- `packages/hooks-runtime/src/client.ts`
- `tests/**/*` (all test files using headers)

**Acceptance criteria:**
- [ ] All `x-rex-token` references updated to `x-cp-token`
- [ ] Gateway clients send correct header
- [ ] Hook clients send correct header
- [ ] Tests updated

---

### 1.6 State Directory Migration (~/.rex → ~/.control-plane)

**Default paths:**
| Old | New |
|-----|-----|
| `~/.rex/state` | `~/.control-plane/state` |
| `~/.rex/logs` | `~/.control-plane/logs` |
| `~/.rex/projects-wrkq.db` | `~/.control-plane/projects-wrkq.db` |

**Files to modify:**
- `packages/control-plane/src/config.ts` - Update defaults
- `packages/cli/src/config.ts` (if separate)

**Migration script (optional):**
Create `scripts/migrate-state-dir.sh`:
```bash
#!/bin/bash
# Migrate ~/.rex to ~/.control-plane
mkdir -p ~/.control-plane
mv ~/.rex/state ~/.control-plane/state 2>/dev/null
mv ~/.rex/logs ~/.control-plane/logs 2>/dev/null
mv ~/.rex/projects-wrkq.db ~/.control-plane/projects-wrkq.db 2>/dev/null
```

**Acceptance criteria:**
- [ ] Default paths point to `~/.control-plane`
- [ ] Config respects `CP_STATE_DIR`, `CP_LOG_DIR`, `CP_WRKQ_DB_PATH` overrides
- [ ] Migration script provided for existing installs
- [ ] Docs updated with new paths

---

### 1.7 Admin UI Storage Key Rename

**Files to modify:**
- `packages/control-plane/admin-ui/` (if exists)
- Any frontend JS using localStorage

**Keys to rename:**
| Old | New |
|-----|-----|
| `rex-admin-token` | `cp-admin-token` |
| `rex-admin-theme` | `cp-admin-theme` |

**Acceptance criteria:**
- [ ] All localStorage keys updated
- [ ] No orphaned old keys in code

---

### 1.8 Update Documentation

**Files to update:**
- `README.md` - Full rewrite for control-plane focus
- `CLAUDE.md` - Update env vars, paths, commands
- `docs/REX_GW_OVERVIEW.md` → rename/update
- `docs/PI_PARITY_INPROCESS.md` - Update references
- `docs/SIDECAR_REWORK.md` - Already uses master/blaster
- `docs/DEBUG_DISCORD_PI.md` - Update paths/vars

**Acceptance criteria:**
- [ ] All docs reference CP_* env vars
- [ ] All docs reference ~/.control-plane paths
- [ ] Shim architecture documented
- [ ] Migration instructions included

---

### 1.9 Create Stub Shim for Development

**Purpose:** Allow control-plane to boot during development before rex repo exists.

**File to create:**
- `packages/control-plane/src/shim/stub-shim.ts`

**Stub behavior:**
```typescript
export const stubShim: SidecarShim = {
  name: 'stub',
  version: '0.0.0',
  async resolveProject() {
    return {}; // No-op, returns empty result
  }
};
```

**Environment variable:**
- `CP_REX_SHIM_STUB=true` → use stub instead of loading external shim

**Acceptance criteria:**
- [ ] Stub shim allows CP to boot without external shim
- [ ] Stub is only used when explicitly enabled
- [ ] Clear warning logged when using stub

---

## Phase 2: Repository Rename

### 2.1 Rename GitHub Repository

**Steps:**
1. Go to GitHub repo settings
2. Rename `rex` → `rex-control-plane`
3. Update all GitHub URLs in:
   - `package.json` (repository field)
   - `README.md`
   - Any CI/CD configs
   - Issue/PR templates

### 2.2 Rename Local Directory

**Steps:**
```bash
cd ~/projects
mv rex rex-control-plane
cd rex-control-plane
git remote set-url origin git@github.com:lherron/rex-control-plane.git
```

### 2.3 Update Cross-Repo References

**Files to check:**
- Any hardcoded paths in scripts
- WRKQ project references
- Claude Code project references

**Acceptance criteria:**
- [ ] GitHub repo renamed
- [ ] Local directory renamed
- [ ] All remotes updated
- [ ] CI/CD still works
- [ ] No broken links in docs

---

## Phase 3: Create Rex Content Repository

### 3.1 Initialize Rex Repository

**Steps:**
```bash
cd ~/projects
mkdir rex
cd rex
git init
npm init -y
```

**Package structure:**
```
rex/
  packages/
    shim/
      src/
        index.ts            # SidecarShim implementation
        manifest.ts         # name/version metadata
      package.json
    personas/
      src/
    skills/
      src/
    tools/
      src/
    hooks/
      src/
    memories/
      src/
    runtime/
      src/                  # Composition utilities
  spaces/
    default/                # Curated space bundles
  docs/
  scripts/
  package.json              # Workspace root
  tsconfig.json
  README.md
```

### 3.2 Implement SidecarShim

**File:** `packages/shim/src/index.ts`

**Implementation:**
```typescript
import type { SidecarShim, ResolveProjectRequest, ResolveProjectResult } from '@lherron/shared';
import { loadPersonas } from '../personas';
import { loadSkills } from '../skills';
import { loadHooks } from '../hooks';
import { loadTools } from '../tools';
import { loadMemories } from '../memories';

export const rexShim: SidecarShim = {
  name: 'rex',
  version: '1.0.0',

  async init(ctx) {
    // Initialize resources if needed
  },

  async resolveProject(req: ResolveProjectRequest): Promise<ResolveProjectResult> {
    if (req.projectId !== 'rex') {
      return {};
    }

    return {
      personas: await loadPersonas(),
      triage: {
        enabled: true,
        mode: 'hybrid',
      },
      code: {
        skills: await loadSkills(),
        hooks: await loadHooks(),
        tools: await loadTools(),
      },
      promptPatches: await loadMemories(),
    };
  },

  async dispose() {
    // Cleanup if needed
  },
};

export default rexShim;
```

### 3.3 Migrate Content from Control-Plane

**Content to migrate:**
- Personas (if any exist in CP)
- Rex-specific skills
- Rex-specific hooks
- Rex-specific tools
- Memory/prompt templates

**Acceptance criteria:**
- [ ] All rex-specific content moved to rex repo
- [ ] Control-plane has no rex-specific content
- [ ] Shim properly loads and returns content

### 3.4 Publish Shim Package

**Options:**
1. **Local path** (dev): `CP_REX_SHIM_PATH=/Users/lherron/projects/rex/packages/shim/dist/index.js`
2. **npm package** (prod): Publish `@lherron/rex-shim` to npm

**Acceptance criteria:**
- [ ] Shim package builds correctly
- [ ] Control-plane can load shim from path
- [ ] Control-plane can load shim from package (if published)

---

## Verification Checklist

### Phase 1 Complete
- [ ] Shim types defined in @lherron/shared
- [ ] Shim loader implemented and integrated
- [ ] All REX_* env vars renamed to CP_*
- [ ] x-rex-token → x-cp-token complete
- [ ] Default state dir is ~/.control-plane
- [ ] Stub shim works for development
- [ ] All tests pass
- [ ] Documentation updated

### Phase 2 Complete
- [ ] GitHub repo renamed to rex-control-plane
- [ ] Local directory renamed
- [ ] All references updated
- [ ] CI/CD working

### Phase 3 Complete
- [ ] Rex repo initialized
- [ ] SidecarShim implemented
- [ ] Content migrated
- [ ] Control-plane boots with rex shim
- [ ] Full integration tested

---

## Risk Mitigation

### Breaking Change Communication
- Update CLAUDE.md prominently
- Add migration section to README
- Consider a one-time migration script

### Rollback Plan
- Keep backup of ~/.rex before migration
- Tag git before Phase 2 rename
- Document manual rollback steps

### Testing Strategy
1. Run full test suite after each phase
2. Manual E2E test with Discord gateway
3. Test shim loading from both path and package
4. Test with stub shim disabled (hard-fail mode)

---

## Open Questions (To Resolve Before Implementation)

1. **Shim path vs package default**: Should `CP_REX_SHIM_PACKAGE` default to `@lherron/rex-shim`, or require explicit config?
   - Recommendation: Default to package name, allow path override for dev

2. **CP_REX_PROJECT_ID**: Should this be configurable or hardcode `rex`?
   - Recommendation: Make configurable with `rex` default

3. **Hot-reload in dev**: Implement shim hot-reload for faster iteration?
   - Recommendation: Defer to post-split enhancement

4. **Multi-shim support**: Support multiple content repos in future?
   - Recommendation: Design for single shim now, document extension points

---

## Implementation Order

1. **1.1** Shim types (foundation)
2. **1.2** Shim loader (depends on 1.1)
3. **1.9** Stub shim (allows testing 1.2)
4. **1.3** Session factory integration (depends on 1.2)
5. **1.4** Env var rename (can parallel with 1.3)
6. **1.5** Header rename (can parallel with 1.4)
7. **1.6** State dir migration (can parallel)
8. **1.7** Admin UI keys (can parallel)
9. **1.8** Documentation (after all code changes)
10. **2.x** Repo rename (after Phase 1 stable)
11. **3.x** Rex repo creation (after Phase 2)

# Proposal: Rename "Space" to "Project" in Control-Plane

## Problem

With the introduction of `@lherron/agent-spaces`, the term "space" now has two meanings:

1. **Agent Space** (new): A composable expertise module containing skills, hooks, tools, and commands. Lives in `~/.asp/spaces/`. Referenced via `binding.spaces[]` array.

2. **Control-Plane Space** (legacy): A project directory configuration with session backend, permissions, and code. Lives in `~/.rex/state/spaces.json`. Referenced via `SpaceConfig`, `SpaceRegistry`, `spaceId`.

This terminology collision is confusing. The control-plane "space" is really a **project** - it represents a working directory where an agent runs.

## Proposal

Rename control-plane "space" terminology to "project":

| Current | Proposed |
|---------|----------|
| `SpaceId` | `ProjectId` |
| `SpaceConfig` | `ProjectConfig` |
| `SpaceRegistry` | `ProjectRegistry` |
| `spaceId` (field) | `projectId` |
| `spaces.json` | `projects.json` |
| `getSpace()` | `getProject()` |
| `listSpaces()` | `listProjects()` |
| `upsertSpace()` | `upsertProject()` |
| `removeSpace()` | `removeProject()` |

## Affected Files (82 files total)

### Core Types (`packages/shared/src/types.ts`)

```typescript
// Before
export type SpaceId = string;
export interface SpaceConfig { spaceId: SpaceId; rootDir: string; ... }

// After
export type ProjectId = string;
export interface ProjectConfig { projectId: ProjectId; rootDir: string; ... }
```

### Envelope Trace

```typescript
// Before
trace?: { gatewayId?: string; spaceId?: SpaceId; runId?: string; ... }

// After
trace?: { gatewayId?: string; projectId?: ProjectId; runId?: string; ... }
```

### Bindings (`packages/protocol/src/ws.ts`)

```typescript
// Before
export const BindingSchema = z.object({
  spaceId: z.string().optional(),      // Legacy: single space
  spaces: z.array(z.string()).optional(), // New: composed spaces
  ...
});

// After
export const BindingSchema = z.object({
  projectId: z.string().optional(),    // Points to a project
  spaces: z.array(z.string()).optional(), // Agent-spaces composition
  ...
});
```

### Registry (`packages/control-plane/src/registry.ts`)

```typescript
// Before
export class SpaceRegistry {
  private spaces = new Map<SpaceId, SpaceConfig>();
  getSpace(spaceId: SpaceId): SpaceConfig | undefined;
  listSpaces(): SpaceConfig[];
  upsertSpace(input: Partial<SpaceConfig>): SpaceConfig;
}

// After
export class ProjectRegistry {
  private projects = new Map<ProjectId, ProjectConfig>();
  getProject(projectId: ProjectId): ProjectConfig | undefined;
  listProjects(): ProjectConfig[];
  upsertProject(input: Partial<ProjectConfig>): ProjectConfig;
}
```

### State Files

```
~/.rex/state/
├── spaces.json    →  projects.json
└── bindings.json  (unchanged, but spaceId → projectId internally)
```

### RenderFrame

```typescript
// Before
interface RenderFrame { runId: RunId; spaceId: SpaceId; ... }

// After
interface RenderFrame { runId: RunId; projectId: ProjectId; ... }
```

### NormalizedInput

```typescript
// Before
interface NormalizedInput { spaceId: SpaceId; ... }

// After
interface NormalizedInput { projectId: ProjectId; ... }
```

## Package Impact Summary

| Package | Files Affected | Scope |
|---------|---------------|-------|
| `shared` | 4 | Types, logging, events |
| `protocol` | 2 | Zod schemas |
| `control-plane` | 25 | Registry, routers, managers |
| `gateway-discord` | 4 | Binding index, render |
| `gateway-terminal` | 5 | UI components |
| `session-agent-sdk` | 4 | Backend, session |
| `session-pi` | 6 | Backend, session, hooks |
| `sidecar` | 2 | Orchestrator, worker |
| `cli` | 1 | Commands |
| `admin-ui` | 15 | Views, API client |
| `text-viewer` | 3 | State, printer |

## Migration Strategy

### Phase 1: Add Aliases (Backward Compatible)

1. Add `ProjectId`, `ProjectConfig` as type aliases
2. Add `projectId` field alongside `spaceId` in schemas
3. Registry methods accept both, prefer `projectId`

```typescript
// types.ts
export type SpaceId = string;
export type ProjectId = SpaceId; // Alias

export interface SpaceConfig { ... }
export type ProjectConfig = SpaceConfig; // Alias
```

### Phase 2: Migrate Internal Usage

1. Update all internal code to use `projectId`
2. Keep `spaceId` in wire formats for compatibility
3. Update admin-ui to use new terminology

### Phase 3: Deprecate Legacy Names

1. Mark `spaceId`, `SpaceConfig` as `@deprecated`
2. Update documentation
3. Log warnings when legacy fields used

### Phase 4: Remove Legacy (Major Version)

1. Remove deprecated aliases
2. Update wire format (breaking change)
3. Provide migration script for `spaces.json` → `projects.json`

## Alternative Names Considered

| Name | Pros | Cons |
|------|------|------|
| **Project** | Intuitive, matches rootDir concept | Common word, may conflict |
| **Workspace** | Familiar term | Discord uses for guilds |
| **Context** | Neutral | Too generic |
| **Environment** | Dev/prod connotation | Usually means env vars |
| **Site** | Short | Not quite right semantically |
| **Target** | Clear | Too build-system-y |

**Recommendation: "Project"** - Best matches the mental model of a codebase/directory where an agent works.

## CLI Changes

```bash
# Before
rex space add /path/to/dir --id myspace
rex space list
rex bind discord <guild> <channel> myspace

# After
rex project add /path/to/dir --id myproject
rex project list
rex bind discord <guild> <channel> myproject --spaces coding,debugging
```

## Terminology Clarity After Rename

| Term | Meaning |
|------|---------|
| **Project** | A working directory with session config, permissions |
| **Space** | A composable expertise module (skills, hooks, tools) |
| **Binding** | Links a conversation (Discord channel) to a project |
| **Session** | A running Claude agent instance |
| **Run** | A single prompt-to-completion cycle |

## Open Questions

1. **Should `getEffectiveSpaceId()` become `getEffectiveProjectId()`?**
   - Yes, for consistency

2. **What about the `spaces` field in bindings (agent-spaces composition)?**
   - Keep as `spaces` - it references agent-spaces, not projects

3. **Timeline for deprecation?**
   - Suggest 2 minor versions with deprecation warnings before removal

## Estimated Effort

- **Phase 1 (Aliases)**: 2-3 hours
- **Phase 2 (Internal)**: 4-6 hours
- **Phase 3 (Deprecation)**: 1-2 hours
- **Phase 4 (Removal)**: 2-3 hours
- **Total**: ~10-14 hours

## Recommendation

Proceed with the rename using the phased approach. The terminology confusion will only get worse as agent-spaces becomes more prominent. Better to fix it now while the user base is small.

# Role-Based ASP Target Selection

**Status:** Draft
**Created:** 2025-01-15
**Author:** Claude

## Overview

This spec describes how WorkItem roles can select specific ASP (Agent Spaces) run targets, enabling role-specific agent configurations. Currently, all runs for a project use the same agent-spaces composition. This change allows different roles (implementer, reviewer, tester, etc.) to use different space compositions, models, and capabilities.

## Motivation

Different roles have different requirements:

| Role | Needs | Current Limitation |
|------|-------|-------------------|
| implementer | Full tooling, write access, opus model | Shares config with all roles |
| reviewer | Read-only tools, analysis focus, cheaper model | Forced to use implementer config |
| tester | Test runners, CI integration | No role-specific test tooling |
| coordinator | Minimal tools, orchestration focus | Carries unnecessary baggage |

By mapping roles to ASP targets, we enable:
- **Cost optimization**: Reviewers use sonnet, implementers use opus
- **Security**: Read-only roles get read-only tool compositions
- **Specialization**: Each role gets purpose-built spaces

## Background: ASP Run Targets

ASP run targets are defined in `asp-targets.toml`:

```toml
schema = 1

[targets.dev]
description = "Default development target"
compose = ["space:rex@stable", "space:tools@stable"]

[targets.implementer]
description = "Implementation role"
compose = ["space:rex@stable", "space:implementer-tools@stable"]
[targets.implementer.claude]
model = "opus"

[targets.reviewer]
description = "Review role"
compose = ["space:rex@stable", "space:review-tools@stable"]
[targets.reviewer.claude]
model = "sonnet"
```

Each target specifies:
- `compose`: Ordered list of space references to merge
- `claude`: Model and CLI options
- `resolver`: Version resolution config

## Design

### 1. Extend RoleDefinition

Add `agentConfig` to role definitions:

```typescript
// packages/shared/src/types.ts
interface RoleAgentConfig {
  /** ASP target name from asp-targets.toml */
  aspTarget?: string;
  /** Model override (independent of aspTarget) */
  model?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';
  /** Session backend override */
  backendKind?: SessionBackendKind;
}

interface RoleDefinition {
  roleName: WorkItemRoleName;
  description?: string;
  allowedRunKinds: RunKind[];
  lockRequirements?: WorkItemLockRequest[];
  capabilities?: {
    repoAccess?: 'none' | 'read' | 'write';
    wrkqMutations?: 'none' | 'comment_only' | 'labels' | 'state_transitions' | 'full';
    canSpawnRoles?: boolean;
  };
  allowedWrkqTransitions?: Array<{ from: TaskState; to: TaskState }>;
  maxParallelPerWorkItem?: number;

  // NEW
  agentConfig?: RoleAgentConfig;
}
```

### 2. Update Role Definitions

```typescript
// packages/control-plane/src/work-items/roles.ts
const roleDefinitions: ReadonlyArray<RoleDefinition> = Object.freeze([
  {
    roleName: 'coordinator',
    description: 'Coordinates work item runs and delegates roles',
    allowedRunKinds: ['coord'],
    capabilities: {
      repoAccess: 'read',
      wrkqMutations: 'comment_only',
      canSpawnRoles: true,
    },
    agentConfig: {
      aspTarget: 'coordinator',
      model: 'sonnet',
    },
  },
  {
    roleName: 'triager',
    description: 'Triages tasks and sets initial state',
    allowedRunKinds: ['triage', 'investigate'],
    lockRequirements: [{ resource: 'wrkq_task_write', mode: 'exclusive' }],
    capabilities: {
      repoAccess: 'read',
      wrkqMutations: 'state_transitions',
    },
    allowedWrkqTransitions: [
      { from: 'draft', to: 'open' },
      { from: 'draft', to: 'cancelled' },
    ],
    agentConfig: {
      aspTarget: 'triager',
      model: 'sonnet',
    },
  },
  {
    roleName: 'implementer',
    description: 'Implements changes and resolves tasks',
    allowedRunKinds: ['implement', 'fix', 'refactor'],
    lockRequirements: [{ resource: 'repo_write', mode: 'exclusive' }],
    capabilities: {
      repoAccess: 'write',
      wrkqMutations: 'state_transitions',
    },
    allowedWrkqTransitions: [
      { from: 'open', to: 'in_progress' },
      { from: 'in_progress', to: 'completed' },
      { from: 'open', to: 'blocked' },
      { from: 'in_progress', to: 'blocked' },
    ],
    agentConfig: {
      aspTarget: 'implementer',
      model: 'opus',
    },
  },
  {
    roleName: 'reviewer',
    description: 'Reviews changes and provides feedback',
    allowedRunKinds: ['review'],
    lockRequirements: [{ resource: 'repo_read', mode: 'shared' }],
    capabilities: {
      repoAccess: 'read',
      wrkqMutations: 'comment_only',
    },
    agentConfig: {
      aspTarget: 'reviewer',
      model: 'sonnet',
    },
  },
  {
    roleName: 'tester',
    description: 'Validates behavior and reports test outcomes',
    allowedRunKinds: ['test'],
    lockRequirements: [{ resource: 'repo_read', mode: 'shared' }],
    capabilities: {
      repoAccess: 'read',
      wrkqMutations: 'comment_only',
    },
    agentConfig: {
      aspTarget: 'tester',
      model: 'sonnet',
    },
  },
]);
```

### 3. Resolution Functions (No Run Interface Changes)

ASP target and model are **derived values** - they can be computed from `run.roleName` + `project` at point of use. No need to store them on the Run interface.

```typescript
// packages/control-plane/src/work-items/agent-config-resolver.ts

interface ResolvedAgentConfig {
  aspTarget?: { projectPath: string; target: string };
  model?: string;
  backendKind?: SessionBackendKind;
}

/**
 * Resolve agent configuration from role and project.
 * Called at materialization time, not stored on Run.
 */
export function resolveAgentConfig(
  project: ProjectConfig,
  role?: RoleDefinition
): ResolvedAgentConfig {
  const result: ResolvedAgentConfig = {};

  // ASP Target resolution: role → project
  const targetName = role?.agentConfig?.aspTarget ?? project.aspTarget?.target;
  if (targetName) {
    result.aspTarget = {
      projectPath: project.aspTarget?.projectPath ?? project.rootDir,
      target: targetName,
    };
  }

  // Model resolution: role → project.sessionBackend → default
  result.model =
    role?.agentConfig?.model ??
    (project.sessionBackend?.kind === 'agent-sdk' ? project.sessionBackend.model : undefined);

  // Backend kind resolution: role → project → default
  result.backendKind =
    role?.agentConfig?.backendKind ??
    project.sessionBackend?.kind;

  return result;
}

/**
 * Convenience function to resolve from a Run.
 */
export function resolveAgentConfigForRun(
  run: Run,
  project: ProjectConfig,
  getRoleDefinition: (name: WorkItemRoleName) => RoleDefinition | undefined
): ResolvedAgentConfig {
  const role = run.roleName ? getRoleDefinition(run.roleName) : undefined;
  return resolveAgentConfig(project, role);
}
```

### 4. Update AgentSpacesPreparer

```typescript
// packages/control-plane/src/agent-spaces-preparer.ts

import { resolveAgentConfigForRun } from './work-items/agent-config-resolver.js';
import { getRoleDefinition } from './work-items/roles.js';

async prepare(options: {
  project: ProjectConfig;
  run: Run;
  sessionId?: SessionId;
  sessionRecord?: SessionRecord;
}): Promise<PrepareResult> {
  const { project, run } = options;

  // Resolve agent config from role at point of use
  const agentConfig = resolveAgentConfigForRun(run, project, getRoleDefinition);

  // Use resolved aspTarget, falling back to project default
  const effectiveAspTarget = agentConfig.aspTarget ?? project.aspTarget;

  // Materialize with effective target
  let materialized: MaterializedAgentSpaces | null = null;
  if (effectiveAspTarget || project.agentSpaces?.length) {
    materialized = await this.agentSpaces.materializeForProject({
      ...project,
      aspTarget: effectiveAspTarget,
    });
  }

  // ... rest of preparation
}
```

### 5. Update SessionBackendRouter for Model Override

```typescript
// packages/control-plane/src/session-backend-router.ts

// The agent-sdk backend should respect model override when sending prompts
async sendUserPrompt(
  projectId: ProjectId,
  text: string,
  opts?: {
    // ... existing opts
    model?: string;  // Resolved from role at call site
  }
): Promise<void> {
  // Pass model to backend
}
```

## Design Rationale: Derived Values Not Stored

ASP target and model are **not stored on the Run interface** because:

1. **Values are fully derivable** from `run.roleName` + `project`:
   ```
   aspTarget.projectPath = project.aspTarget?.projectPath ?? project.rootDir
   aspTarget.target = role.agentConfig?.aspTarget ?? project.aspTarget?.target
   model = role.agentConfig?.model ?? project.sessionBackend?.model
   ```

2. **Avoids inconsistency** - stored derived values can drift from source of truth

3. **Simpler Run interface** - Run already has `roleName`, no need to duplicate

4. **Flexibility** - role definitions can change without migrating stored runs

The `roleName` on Run serves as the **key** to look up agent config at runtime.

## Resolution Priority

Configuration resolves with the following priority (highest first):

```
1. Role's agentConfig.aspTarget
2. WorkItem-level override (future)
3. Project's aspTarget
4. Project's agentSpaces array
5. Auto-detect from registry
```

For model:
```
1. Role's agentConfig.model
2. Project's sessionBackend.model
3. Default (sonnet)
```

## Example: Full Configuration

### Project asp-targets.toml

```toml
# /path/to/project/asp-targets.toml
schema = 1

[claude]
# Default model for all targets (can be overridden per-target)
model = "sonnet"

[targets.dev]
description = "Default interactive development"
compose = ["space:rex@stable", "space:dev-tools@stable"]

[targets.coordinator]
description = "Coordination role - minimal tooling"
compose = ["space:rex-core@stable"]
[targets.coordinator.claude]
model = "sonnet"

[targets.triager]
description = "Triage role - analysis tools"
compose = ["space:rex@stable", "space:triage-tools@stable"]

[targets.implementer]
description = "Implementation role - full tooling"
compose = [
  "space:rex@stable",
  "space:dev-tools@stable",
  "space:git-tools@stable",
  "space:test-tools@stable"
]
[targets.implementer.claude]
model = "opus"

[targets.reviewer]
description = "Review role - read-only analysis"
compose = ["space:rex@stable", "space:review-tools@stable"]

[targets.tester]
description = "Testing role - test runners"
compose = ["space:rex@stable", "space:test-tools@stable", "space:ci-tools@stable"]
```

### Project Configuration

```json
{
  "projectId": "my-project",
  "rootDir": "/path/to/project",
  "aspTarget": {
    "projectPath": "/path/to/project",
    "target": "dev"
  },
  "sessionBackend": {
    "kind": "agent-sdk",
    "model": "sonnet"
  }
}
```

### Resulting Behavior

| Role | ASP Target | Model | Spaces Loaded |
|------|------------|-------|---------------|
| coordinator | coordinator | sonnet | rex-core |
| triager | triager | sonnet | rex, triage-tools |
| implementer | implementer | opus | rex, dev-tools, git-tools, test-tools |
| reviewer | reviewer | sonnet | rex, review-tools |
| tester | tester | sonnet | rex, test-tools, ci-tools |
| (ad-hoc run) | dev | sonnet | rex, dev-tools |

## Migration Path

### Phase 1: Add Types (Non-Breaking)
- Add `RoleAgentConfig` type to `shared/types.ts`
- Add `agentConfig` field to `RoleDefinition` (optional)
- No changes to `Run` interface (values are derived, not stored)

### Phase 2: Add Resolution Module
- Create `work-items/agent-config-resolver.ts` with `resolveAgentConfig()`
- Export from work-items module

### Phase 3: Wire Up Preparer
- Update `AgentSpacesPreparer.prepare()` to call resolver
- Pass resolved aspTarget to materialization

### Phase 4: Configure Roles
- Add `agentConfig` to each role definition in `roles.ts`
- Create role-specific targets in project asp-targets.toml

### Phase 5: Backend Model Override
- Update `SessionBackendRouter` to accept model override
- Update agent-sdk backend to use model override in API calls

## Testing

### Unit Tests
- `resolveAgentConfig(project, role)` returns role's aspTarget when set
- `resolveAgentConfig(project, role)` falls back to project.aspTarget when role has none
- `resolveAgentConfig(project, undefined)` returns project defaults for ad-hoc runs
- Model resolution follows priority: role → project → undefined

### Integration Tests
- Run with `roleName: 'implementer'` materializes implementer target
- Run with `roleName: 'reviewer'` materializes reviewer target
- Run with no roleName (ad-hoc) materializes project default target
- Missing asp-targets.toml target logs warning but doesn't fail

## Open Questions

1. **WorkItem-level override?** Should WorkItems be able to override the role's aspTarget?
   - Use case: "This specific task needs extra tooling"
   - Recommendation: Defer to future spec

2. **Dynamic role registration?** Should roles be configurable per-project rather than global?
   - Use case: Project-specific roles with custom capabilities
   - Recommendation: Keep global for MVP, add project override later

3. **Target validation?** Should CP validate that aspTarget exists in asp-targets.toml?
   - Trade-off: Fail-fast vs flexibility
   - Recommendation: Warn but don't fail (target might be created later)

## Related Documents

- ASP Targets: `agents/spaces/packages/config/src/core/types/targets.ts`
- Role Definitions: `control-plane/src/work-items/roles.ts`
- Agent Spaces Integration: `control-plane/src/agent-spaces-integration.ts`

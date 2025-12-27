# Implementation Plan: PI Parity Preprocess

This plan translates `PI_PARITY_PREPROCESS.md` into actionable implementation tasks across three phases.

---

## Overview

```
Phase 0 (Foundation)     Phase 1 (Runtime)        Phase 2 (Policy)
━━━━━━━━━━━━━━━━━━━━    ━━━━━━━━━━━━━━━━━━━━    ━━━━━━━━━━━━━━━━━━━━
• Tool pre-gating        • Prompt mutation        • Policy engine
• Prompt observability   • JIT code injection     • Runtime config
• Project code storage   • Injection lifecycle    • Guardrails
• Project code loading
```

**Dependencies:** Phase 1 requires Phase 0 complete. Phase 2 can partially overlap with Phase 1.

---

## Phase 0: Foundation (P0)

### Epic 0.1: Tool Pre-Gating

**Goal:** Tools require CP permission BEFORE execution; denied tools never run.

#### Task 0.1.1: Create CP Permission Hook Factory

**Files:**
- `packages/session-pi/src/hooks/cp-permission-hook.ts` (new)

**Implementation:**
```ts
export function createCPPermissionHook(
  permissionManager: PermissionManager
): HookFactory {
  return (pi: HookAPI) => {
    pi.on('tool_call', async (event, ctx) => {
      const decision = await permissionManager.requestPermission({
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        input: event.input,
      });
      if (!decision.approved) {
        return { block: true, reason: decision.reason };
      }
    });
  };
}
```

**Acceptance:**
- [ ] Hook blocks tool execution until CP responds
- [ ] Denied tools return error to LLM without side effects
- [ ] Auto-allow rules skip permission request

**Depends on:** None

---

#### Task 0.1.2: Integrate Permission Hook into Session Creation

**Files:**
- `packages/session-pi/src/pi-session.ts` (modify)
- `packages/session-pi/src/pi-backend.ts` (modify)

**Implementation:**
- Pass `hooks: [{ factory: createCPPermissionHook(pm) }]` to `createAgentSession()`
- Remove post-execution permission emitting (now handled pre-execution)

**Acceptance:**
- [ ] All tool calls route through CP permission before execution
- [ ] Existing permission UI continues to work
- [ ] Auto-allow patterns bypass permission request

**Depends on:** 0.1.1

---

#### Task 0.1.3: Update PermissionManager for Pre-Execution Flow

**Files:**
- `packages/control-plane/src/services/permission-manager.ts` (modify)

**Implementation:**
- Add `requestPermission()` that returns `Promise<{ approved: boolean; reason?: string }>`
- Support timeout with configurable default (e.g., 5 minutes)
- Integrate with existing permission store and auto-allow rules

**Acceptance:**
- [ ] Synchronous permission decisions return immediately
- [ ] Pending permissions block until user responds or timeout
- [ ] Timeout returns denial with reason

**Depends on:** None (can parallel with 0.1.1)

---

### Epic 0.2: Prompt Observability

**Goal:** CP can preview full prompt composition via API.

#### Task 0.2.1: Define PromptContext Types

**Files:**
- `packages/shared/src/prompt-context.ts` (new)

**Implementation:**
- Define `PromptContext` interface per spec Section 2.1
- Define `RuntimeSettings` interface
- Export from `packages/shared/src/index.ts`

**Acceptance:**
- [ ] Types compile and are importable from @lherron/shared
- [ ] All fields from spec Section 2.1 present

**Depends on:** None

---

#### Task 0.2.2: Create Prompt Context Builder

**Files:**
- `packages/session-pi/src/prompt/context-builder.ts` (new)

**Implementation:**
```ts
export async function buildPromptContext(
  session: PISession,
  projectConfig: ProjectConfig,
  userPrompt?: string
): Promise<PromptContext> {
  // 1. Load base prompt via PI SDK buildSystemPrompt()
  // 2. Load context files via loadProjectContextFiles()
  // 3. Load skills (discovered + project-persistent)
  // 4. Get tools list from session config
  // 5. Get hooks list
  // 6. Apply static overrides from projectConfig
  // 7. Compose final prompt
  // 8. Build requestMessages array
  // 9. Estimate tokens
}
```

**Acceptance:**
- [ ] Returns complete PromptContext with all components
- [ ] Token estimate within 10% of actual
- [ ] Works with and without userPrompt

**Depends on:** 0.2.1

---

#### Task 0.2.3: Add Prompt Preview Admin Endpoint

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)
- `packages/protocol/src/admin.ts` (modify)

**Implementation:**
- Add `POST /admin/sessions/:id/prompt/preview`
- Request body: `{ userPrompt?: string }`
- Response: `PromptContext`

**Acceptance:**
- [ ] Returns full PromptContext for active session
- [ ] Optionally accepts userPrompt to preview specific run
- [ ] Returns 404 for unknown session

**Depends on:** 0.2.2

---

### Epic 0.3: Project Code Storage

**Goal:** Store skills (markdown), hooks (TypeScript), tools (TypeScript) in ProjectConfig.

#### Task 0.3.1: Extend ProjectConfig Schema

**Files:**
- `packages/shared/src/project-config.ts` (modify or new)
- `packages/control-plane/src/services/project-store.ts` (modify)

**Implementation:**
```ts
interface ProjectConfig {
  // ... existing fields ...
  code: {
    skills: ProjectSkillCode[];
    hooks: ProjectHookCode[];
    tools: ProjectToolCode[];
  };
}
```

**Acceptance:**
- [ ] ProjectConfig validates with code field
- [ ] Existing projects migrate with empty code arrays
- [ ] Config persists to disk correctly

**Depends on:** None

---

#### Task 0.3.2: Create Project Code Store

**Files:**
- `packages/control-plane/src/services/project-code-store.ts` (new)

**Implementation:**
- CRUD operations for skills/hooks/tools
- Content hash computation (SHA-256)
- Validation (markdown for skills, TypeScript syntax for hooks/tools)

**Acceptance:**
- [ ] Create/read/update/delete for all three code types
- [ ] Content hash computed on create/update
- [ ] Invalid content rejected with error message

**Depends on:** 0.3.1

---

#### Task 0.3.3: Add Project Code Admin Endpoints

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)
- `packages/protocol/src/admin.ts` (modify)

**Implementation:**
- `POST /admin/projects/:id/code` - create
- `GET /admin/projects/:id/code` - list
- `GET /admin/projects/:id/code/:codeId` - get
- `PUT /admin/projects/:id/code/:codeId` - update
- `DELETE /admin/projects/:id/code/:codeId` - delete
- `POST /admin/projects/:id/code/:codeId/enable` - enable
- `POST /admin/projects/:id/code/:codeId/disable` - disable

**Acceptance:**
- [ ] All endpoints work per spec Section 5.4
- [ ] Proper error responses (400, 404, 500)
- [ ] Audit entries emitted for all mutations

**Depends on:** 0.3.2

---

### Epic 0.4: Project Code Loading

**Goal:** Load project code at session start and pass to PI SDK.

#### Task 0.4.1: Create TypeScript Transpiler Service

**Files:**
- `packages/session-pi/src/transpiler/index.ts` (new)
- `packages/session-pi/src/transpiler/cache.ts` (new)

**Implementation:**
- Use esbuild for TypeScript → JavaScript
- Cache compiled modules by content hash
- Validate exports match expected contract (HookFactory, CustomToolFactory)

**Acceptance:**
- [ ] Transpiles valid TypeScript to executable JavaScript
- [ ] Cache hit returns same module instance
- [ ] Invalid TypeScript returns error with line/column

**Depends on:** None

---

#### Task 0.4.2: Create Skill Materializer

**Files:**
- `packages/session-pi/src/skills/materializer.ts` (new)

**Implementation:**
```ts
export async function materializeSkills(
  projectId: string,
  skills: ProjectSkillCode[],
  stateDir: string
): Promise<Skill[]> {
  const result: Skill[] = [];
  for (const skill of skills.filter(s => s.enabled)) {
    const skillDir = path.join(stateDir, 'projects', projectId, 'skills', skill.name);
    const skillPath = path.join(skillDir, 'SKILL.md');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(skillPath, skill.markdown);
    result.push({
      name: skill.name,
      description: skill.description,
      filePath: skillPath,
      baseDir: skillDir,
      source: 'rex-project',
    });
  }
  return result;
}
```

**Acceptance:**
- [ ] Creates SKILL.md files in correct directory structure
- [ ] Returns Skill[] compatible with PI SDK
- [ ] Handles special characters in skill names

**Depends on:** 0.3.1

---

#### Task 0.4.3: Integrate Project Code into Session Creation

**Files:**
- `packages/session-pi/src/pi-session.ts` (modify)

**Implementation:**
- Load project code from ProjectConfig
- Materialize skills to disk
- Transpile hooks and tools
- Pass all to `createAgentSession()`:
  - `skills: [...discovered, ...projectSkills]`
  - `hooks: [cpPermissionHook, ...projectHooks]`
  - `customTools: [...projectTools]`

**Acceptance:**
- [ ] Project skills appear in system prompt
- [ ] Project hooks execute on events
- [ ] Project tools callable by agent

**Depends on:** 0.4.1, 0.4.2, 0.1.2

---

### Phase 0 Milestone Checklist

- [ ] Tool calls blocked until CP permission (no side effects on deny)
- [ ] `prompt.preview` returns full PromptContext
- [ ] Project code CRUD via admin API
- [ ] Project skills/hooks/tools load at session start

---

## Phase 1: Runtime Control (P1)

### Epic 1.1: Prompt Mutation

**Goal:** CP can patch prompts at runtime with scope and TTL.

#### Task 1.1.1: Create Runtime Patch Store

**Files:**
- `packages/control-plane/src/services/runtime-patch-store.ts` (new)

**Implementation:**
- Store patches keyed by sessionId
- Support scope: 'run' | 'session'
- TTL expiration with automatic cleanup
- Patch types: append, prepend, replace, section-replace, regex

**Acceptance:**
- [ ] Patches stored and retrievable
- [ ] TTL expiration works
- [ ] Run-scoped patches removed after run

**Depends on:** None

---

#### Task 1.1.2: Integrate Patches into Prompt Building

**Files:**
- `packages/session-pi/src/prompt/context-builder.ts` (modify)
- `packages/session-pi/src/prompt/patch-applier.ts` (new)

**Implementation:**
- Load patches from RuntimePatchStore before prompt composition
- Apply patches in priority order
- Log before/after for audit

**Acceptance:**
- [ ] Patches visible in prompt.preview
- [ ] Patches applied to actual runs
- [ ] Audit log shows patch application

**Depends on:** 1.1.1, 0.2.2

---

#### Task 1.1.3: Add Prompt Patch Admin Endpoints

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)

**Implementation:**
- `POST /admin/sessions/:id/prompt/patch`
- `DELETE /admin/sessions/:id/prompt/patches/:patchId`
- `GET /admin/sessions/:id/prompt/patches`
- `GET /admin/sessions/:id/prompt/history`

**Acceptance:**
- [ ] Patches create/list/delete work
- [ ] History shows all mutations with timestamps

**Depends on:** 1.1.1

---

### Epic 1.2: JIT Code Injection

**Goal:** CP can inject session-scoped skills/hooks/tools.

#### Task 1.2.1: Create Injection Registry

**Files:**
- `packages/control-plane/src/services/injection-registry.ts` (new)

**Implementation:**
- Store injections keyed by sessionId + injectionId
- Support scope: 'run' | 'session'
- TTL expiration
- Content hash for deduplication

**Acceptance:**
- [ ] Injections stored and retrievable
- [ ] TTL expiration works
- [ ] Scope-based cleanup on run/session end

**Depends on:** None

---

#### Task 1.2.2: Add Injection Admin Endpoints

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)

**Implementation:**
- `POST /admin/sessions/:id/inject/skill`
- `POST /admin/sessions/:id/inject/hook`
- `POST /admin/sessions/:id/inject/tool`
- `GET /admin/sessions/:id/injections`
- `GET /admin/sessions/:id/injections/:injectionId`
- `DELETE /admin/sessions/:id/injections/:injectionId`

**Acceptance:**
- [ ] All CRUD operations work
- [ ] Skill injections validate markdown frontmatter
- [ ] Hook/tool injections validate TypeScript syntax

**Depends on:** 1.2.1

---

#### Task 1.2.3: Integrate Injections into Session

**Files:**
- `packages/session-pi/src/pi-session.ts` (modify)
- `packages/session-pi/src/injections/loader.ts` (new)

**Implementation:**
- Load injections from registry at run start (pipeline Stage 6.5)
- Materialize skill injections to disk
- Transpile hook/tool injections
- Pass to PI SDK

**Acceptance:**
- [ ] Injected skills readable by agent
- [ ] Injected hooks fire on events
- [ ] Injected tools callable

**Depends on:** 1.2.1, 0.4.1, 0.4.2

---

#### Task 1.2.4: Injection Lifecycle Cleanup

**Files:**
- `packages/session-pi/src/injections/lifecycle.ts` (new)

**Implementation:**
- Clean up run-scoped injections after run completes
- Clean up session-scoped injections on session end
- Delete materialized skill files on cleanup

**Acceptance:**
- [ ] Run-scoped injections removed after run
- [ ] Session-scoped injections removed on session end
- [ ] No orphaned skill files on disk

**Depends on:** 1.2.3

---

### Phase 1 Milestone Checklist

- [ ] `prompt.patch` changes visible in preview and applied to runs
- [ ] JIT skill/hook/tool injection works
- [ ] Injection cleanup per scope/TTL

---

## Phase 2: Policy & Config (P2)

### Epic 2.1: Policy Engine

**Goal:** Reusable policies for tool gating and guardrails.

#### Task 2.1.1: Define Policy Schema

**Files:**
- `packages/shared/src/policy.ts` (new)

**Implementation:**
- Define `Policy` interface per spec Section 4.1
- Tool allow/deny/requireApproval
- Input validation rules
- Guardrails (maxTokens, maxToolCalls, etc.)

**Acceptance:**
- [ ] Policy schema validates correctly
- [ ] All fields from spec present

**Depends on:** None

---

#### Task 2.1.2: Create Policy Store

**Files:**
- `packages/control-plane/src/services/policy-store.ts` (new)

**Implementation:**
- CRUD for policies
- Activation rules (projects, models, always)
- Retrieve effective policies for session

**Acceptance:**
- [ ] Policies create/read/update/delete
- [ ] Effective policy computed from activation rules

**Depends on:** 2.1.1

---

#### Task 2.1.3: Create Policy Evaluator

**Files:**
- `packages/session-pi/src/policy/evaluator.ts` (new)

**Implementation:**
- Evaluate tool calls against policy rules
- Check allow/deny lists
- Validate inputs against rules
- Check guardrails

**Acceptance:**
- [ ] Denied tools blocked
- [ ] Input validation transforms/rejects
- [ ] Guardrail violations reported

**Depends on:** 2.1.1

---

#### Task 2.1.4: Integrate Policy into Permission Hook

**Files:**
- `packages/session-pi/src/hooks/cp-permission-hook.ts` (modify)

**Implementation:**
- Load effective policies for session
- Evaluate tool calls against policies before requesting permission
- Auto-deny/auto-allow based on policy

**Acceptance:**
- [ ] Policy allow/deny supersedes manual permission
- [ ] requireApproval tools still prompt user
- [ ] Policy violations logged

**Depends on:** 2.1.3, 0.1.1

---

#### Task 2.1.5: Add Policy Admin Endpoints

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)

**Implementation:**
- `POST /admin/sessions/:id/policy` - attach policy
- `DELETE /admin/sessions/:id/policy` - detach policy
- `POST /admin/sessions/:id/tools/allowlist`
- `POST /admin/sessions/:id/tools/denylist`
- `POST /admin/sessions/:id/tools/require-approval`
- `POST /admin/sessions/:id/tools/pre-authorize`

**Acceptance:**
- [ ] Policy attachment works
- [ ] Tool list overrides work
- [ ] Pre-authorization works with TTL/maxUses

**Depends on:** 2.1.2

---

### Epic 2.2: Runtime Config Patching

**Goal:** Hot-patch session config where possible.

#### Task 2.2.1: Identify Hot-Patchable vs Restart-Required Settings

**Files:**
- `packages/session-pi/src/config/patchable.ts` (new)

**Implementation:**
Document and implement:
- Hot-patchable: thinkingLevel, tool policies, settings
- Restart-required: model, tool list changes

**Acceptance:**
- [ ] Clear documentation of what's hot-patchable
- [ ] Runtime check for patch applicability

**Depends on:** None

---

#### Task 2.2.2: Implement Config Patch Application

**Files:**
- `packages/session-pi/src/config/patcher.ts` (new)

**Implementation:**
- Apply hot patches immediately
- Queue restart-required patches
- Return `{ restartRequired: boolean, effectiveConfig }`

**Acceptance:**
- [ ] Hot patches take effect next run
- [ ] Restart-required patches flagged correctly

**Depends on:** 2.2.1

---

#### Task 2.2.3: Add Config Admin Endpoints

**Files:**
- `packages/control-plane/src/admin-router.ts` (modify)

**Implementation:**
- `POST /admin/sessions/:id/config/patch`
- `POST /admin/sessions/:id/config/reset`
- `GET /admin/sessions/:id/config/diff`

**Acceptance:**
- [ ] Config patches apply
- [ ] Reset returns to static config
- [ ] Diff shows static vs runtime vs effective

**Depends on:** 2.2.2

---

### Epic 2.3: Guardrails

**Goal:** Enforce limits on runaway sessions.

#### Task 2.3.1: Implement Guardrail Checks

**Files:**
- `packages/session-pi/src/guardrails/checker.ts` (new)

**Implementation:**
- Track tokens per run
- Track tool calls per run
- Track run duration
- Abort on violation

**Acceptance:**
- [ ] Token limit enforced
- [ ] Tool call limit enforced
- [ ] Duration limit enforced
- [ ] Clear error on violation

**Depends on:** 2.1.1

---

#### Task 2.3.2: Integrate Guardrails into Run Loop

**Files:**
- `packages/session-pi/src/pi-session.ts` (modify)

**Implementation:**
- Check guardrails after each tool call
- Check guardrails after each LLM response
- Abort run if violated

**Acceptance:**
- [ ] Guardrails checked continuously
- [ ] Run aborts cleanly on violation
- [ ] User notified of reason

**Depends on:** 2.3.1

---

### Phase 2 Milestone Checklist

- [ ] Policies enforce tool allow/deny/requireApproval
- [ ] Input validation works per policy rules
- [ ] Config patches apply (hot or with restart)
- [ ] Guardrails abort runaway sessions

---

## Implementation Order

```
Week 1-2: Phase 0 Foundation
├── 0.1.1 CP Permission Hook Factory
├── 0.1.3 PermissionManager Update (parallel)
├── 0.2.1 PromptContext Types (parallel)
├── 0.3.1 ProjectConfig Schema (parallel)
│
├── 0.1.2 Integrate Permission Hook (after 0.1.1)
├── 0.2.2 Prompt Context Builder (after 0.2.1)
├── 0.3.2 Project Code Store (after 0.3.1)
├── 0.4.1 TypeScript Transpiler (parallel)
│
├── 0.2.3 Prompt Preview Endpoint (after 0.2.2)
├── 0.3.3 Project Code Endpoints (after 0.3.2)
├── 0.4.2 Skill Materializer (after 0.3.1)
│
└── 0.4.3 Integrate Project Code (after 0.4.1, 0.4.2, 0.1.2)

Week 3-4: Phase 1 Runtime Control
├── 1.1.1 Runtime Patch Store
├── 1.2.1 Injection Registry (parallel)
│
├── 1.1.2 Patches in Prompt Building (after 1.1.1)
├── 1.1.3 Prompt Patch Endpoints (after 1.1.1)
├── 1.2.2 Injection Endpoints (after 1.2.1)
│
├── 1.2.3 Integrate Injections (after 1.2.1)
└── 1.2.4 Injection Lifecycle (after 1.2.3)

Week 5-6: Phase 2 Policy & Config
├── 2.1.1 Policy Schema
├── 2.2.1 Patchable Settings (parallel)
│
├── 2.1.2 Policy Store (after 2.1.1)
├── 2.1.3 Policy Evaluator (after 2.1.1)
├── 2.2.2 Config Patcher (after 2.2.1)
│
├── 2.1.4 Policy in Permission Hook (after 2.1.3)
├── 2.1.5 Policy Endpoints (after 2.1.2)
├── 2.2.3 Config Endpoints (after 2.2.2)
│
├── 2.3.1 Guardrail Checks (after 2.1.1)
└── 2.3.2 Guardrails in Run Loop (after 2.3.1)
```

---

## Testing Strategy

### Unit Tests
- Each new service has unit tests
- Mock PI SDK for session-pi tests
- Mock HTTP for control-plane tests

### Integration Tests
- End-to-end permission flow (request → UI → response → tool execution)
- Project code lifecycle (create → load → execute → update → reload)
- Injection lifecycle (inject → execute → cleanup)

### Manual Testing
- Discord gateway with real PI session
- Verify prompt preview matches actual execution
- Verify tool blocking prevents side effects

---

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| PI SDK API changes | Pin version, abstract behind adapters |
| Permission latency | Configurable timeout, auto-allow patterns |
| Transpilation errors | Validate on upload, clear error messages |
| Skill file conflicts | Namespace by projectId, clean on update |
| Memory leaks from caching | LRU cache with size limit, weak refs where possible |

---

## Success Metrics

1. **Tool pre-gating:** 100% of tool calls blocked before execution when permission denied
2. **Prompt observability:** Preview matches actual prompt sent to model
3. **Project code:** Skills/hooks/tools load and execute correctly
4. **Injection lifecycle:** No orphaned files or memory leaks after cleanup
5. **Policy enforcement:** All policy rules correctly applied
6. **Guardrails:** Runaway sessions abort within configured limits

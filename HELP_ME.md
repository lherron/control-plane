# HELP_ME: PI Feature Parity + Runtime Control (for a stronger model)

We need a **real** spec + plan for PI feature parity that goes beyond static config overrides. The control-plane must have an **out‑of‑band agent** capable of **runtime manipulation** of pi sessions, especially system prompt composition and execution controls. The current docs are insufficient.

## Goal
Design a system where control‑plane can:
- **Observe** full prompt composition (base prompt + context + skills + tools + CP overrides).
- **Intercept** and **mutate** the prompt **before each run**.
- **Patch** runtime configuration (model, thinking, tools, hooks, skills, queue mode, etc.) without restarting, or with a controlled restart if required.
- **Control session execution** (pause/resume/abort, compact, branch, switch session, export).
- **Gate tools pre‑execution** with Rex permissions (not after tool runs).
- Provide all of the above via APIs + an out‑of‑band CP agent tooling surface.

## Repo context
- Rex backend: `packages/session-pi/`, `packages/control-plane/`, `packages/shared/`, `packages/admin-ui/`
- Pi SDK: `~/tools/pi-mono/packages/coding-agent/`, `agent/`, `ai/`
- Current session-pi is limited to: model/provider/thinking/additionalTools/persistSessions.
- No runtime intercepts or prompt inspection today.

## What we need you to deliver
1) **Rewritten PI_FEATURE_PARITY_SPEC.md**
   - Emphasize runtime control and prompt interception as first‑class capabilities.
   - Include a **prompt pipeline** with hook points (build → intercept → final).
   - Define an **interceptor contract** (input prompt context + mutation output + audit log).
   - Define runtime **CP agent tools** (prompt preview/patch, config patching, session ops, tool gating, observability).
   - Propose architecture components needed (policy engine, runtime patch store, audit log, artifact/secret store).
   - Include API endpoints required for runtime control.

2) **Rewritten PLAN.md**
   - Phased implementation focusing on runtime interception, policy engine, tool gating, and session controls.

3) (Optional) **Rewritten PI_GAP_ANALYSIS.md**
   - Focus on dynamic/runtime gaps, not just static config mismatches.

## Specific expectations
- The **system prompt override** must not be a dumb string. It must support intercept/enhance logic.
- Control‑plane should expose a **prompt preview** API returning the **component breakdown**.
- Runtime patches must be **scoped** (session/run), have **TTL**, and be **auditable**.
- CP agent needs tools that can **pause/abort/compact/branch/switch/export** sessions.
- Tool permissioning must be **pre‑execution**, not post‑tool.

## Useful file references
- pi SDK createAgentSession: `~/tools/pi-mono/packages/coding-agent/src/core/sdk.ts`
- Settings manager: `~/tools/pi-mono/packages/coding-agent/src/core/settings-manager.ts`
- System prompt builder: `~/tools/pi-mono/packages/coding-agent/src/core/system-prompt.ts`
- Session manager: `~/tools/pi-mono/packages/coding-agent/src/core/session-manager.ts`
- Hooks: `~/tools/pi-mono/packages/coding-agent/src/core/hooks/*`
- Current session-pi: `packages/session-pi/src/pi-session.ts`, `packages/session-pi/src/pi-backend.ts`
- Control plane router: `packages/control-plane/src/index.ts`

## Deliverables
Overwrite these files with stronger versions:
- `PI_FEATURE_PARITY_SPEC.md`
- `PLAN.md`
- (Optional) `PI_GAP_ANALYSIS.md`

Be direct, detailed, and assume the control‑plane agent is part of the system, not a separate product.

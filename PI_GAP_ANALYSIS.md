# PI Gap Analysis: Runtime Control Deficiencies

This document identifies the **dynamic/runtime gaps** between what the PI SDK can support and what Rex
control-plane can currently leverage. The focus is runtime manipulation capabilities, not static config
mismatches.

---

## Executive Summary

The current `session-pi` integration treats PI as a mostly black-box “prompt runner” with static configuration
at session creation time. Rex control-plane (CP) has:
- no visibility into prompt composition,
- no ability to mutate prompts before runs,
- no runtime patch model (scope/TTL/audit),
- and critically, no **pre-execution** tool permission gating.

### Gap categories

| Category | Severity | Current state | Required state |
|----------|----------|---------------|----------------|
| Prompt observability | **Critical** | None | Full component breakdown via API |
| Prompt mutation | **Critical** | None | Runtime intercept + patch (pre-run) |
| Tool pre-gating | **Critical** | Post-execution hooks only | Pre-execution block/approve/transform |
| Session control | **High** | Limited | Pause/resume/abort/compact/branch/switch/export |
| Config patching | **High** | None | Hot patch where possible + controlled restart |
| Policy engine | **Medium** | None | Reusable rules + guardrails |
| Observability | **Medium** | Events only | Runs/metrics/history + audit |

---

## 1. Prompt Observability Gaps

### 1.1 No prompt component visibility

PI SDK capability (conceptual):
- Builds system prompt from multiple sources (base prompt, tools, context files, skills).
- Can load context files chain (AGENTS/CLAUDE).
- Can discover skills and format them into the system prompt.
- Has the full tool list and descriptions during prompt construction.

Current `session-pi` state:
- CP cannot preview the prompt that will be sent.
- CP cannot see base prompt, context files, skills, tools, or hook metadata.

Gap impact:
- No reliable debugging of “why did the model behave this way?”
- No audit trail of what was sent to the model.
- No targeted mutations (you can’t “replace section X” if sections aren’t observable).

Required capability:
```ts
// CP should be able to call:
const ctx = await session.getPromptContext();
// Returns:
{
  basePrompt: '...',
  contextFiles: [...], // includes source tags global/ancestor/project
  skills: [...],
  tools: [...],
  hooks: [...],
  staticOverrides: {...},
  userPrompt: '...', // present when previewing a specific run (or provided for preview)
  composedPrompt: '...',
  requestMessages: [
    { role: 'system', content: '...' },
    { role: 'user', content: '...' }
  ],
  tokenEstimate: 12500
}
```

### 1.2 No prompt history

PI SDK capability (conceptual):
- Session persistence provides a history of entries and compactions.

Current `session-pi` state:
- No prompt history endpoint.
- No “prompt hash per run” logging.

Gap impact:
- No ability to investigate past runs or correlate prompt changes with outcomes.

---

## 2. Prompt Mutation Gaps

### 2.1 No runtime prompt modification

PI SDK capability (conceptual):
- Hooks/wrappers can intercept prompt construction and/or LLM calls depending on harness surface.

Current `session-pi` state:
- Any “system prompt override” is effectively start-time and opaque (or not present at all).
- No per-run interception points.

Gap impact:
- CP cannot inject context mid-session or apply guardrails dynamically.
- No safe A/B testing or per-run experimentation.

Required capability:
```ts
await session.patchPrompt({
  type: 'append',
  content: '\\n\\nIMPORTANT: Treat this as production change control.',
  scope: 'session',
  ttl: 3600
});
```

### 2.2 No prompt interception before execution

Current `session-pi` state:
- CP cannot validate or block prompts before sending to the model.

Gap impact:
- Cannot enforce policy at the most important boundary (before the model sees the prompt).

Required capability:
```ts
session.addPromptInterceptor(async (ctx) => {
  if (ctx.composedPrompt.includes('EXFILTRATE') || ctx.userPrompt?.includes('EXFILTRATE')) {
    throw new Error('Prompt blocked by policy');
  }
  return ctx;
});
```

---

## 3. Tool Gating Gaps (critical)

### 3.1 Post-execution only

Current `session-pi` state:
- Tool lifecycle is observed via events/hooks, but tools execute without CP being able to block first.

Gap impact:
- Dangerous side effects can occur before CP denies a tool.
- Permission UX becomes logging, not enforcement.

Required capability:
```ts
// Wrap tools with pre-execution gating
const wrappedTool = wrapToolWithGating(tool, async (params) => {
  const decision = await cp.requestPreApproval(tool.name, params);
  if (!decision.approved) throw new Error('Tool denied');
});
```

### 3.2 No policy-based tool filtering

Current `session-pi` state:
- No runtime allow/deny/require-approval policy for tools.

Gap impact:
- Cannot restrict tools for specific sessions/users or after security events.

Required capability:
```ts
await session.setToolPolicy({
  allowlist: ['Read', 'Grep', 'Glob'],
  // or denylist / requireApproval
});
```

### 3.3 No input validation/transformation

Current `session-pi` state:
- Tool inputs pass through unvalidated.

Gap impact:
- Cannot sanitize dangerous inputs, redact secrets, or enforce constraints.

---

## 4. Session Control Gaps

### 4.1 No pause/resume

Current `session-pi` state:
- No concept of “paused”.

Gap impact:
- Operators cannot pause sessions for review/maintenance.

Required capability:
```ts
await session.pause({ reason: 'Manual review required' });
await session.resume();
```

### 4.2 No compaction control

Current `session-pi` state:
- No CP-triggerable compaction with custom instructions.

Gap impact:
- Cannot compact strategically to reduce cost or improve quality.

Required capability:
```ts
const result = await session.compact({
  instructions: 'Focus on the database schema decisions',
  force: true
});
```

### 4.3 No branching/switching/export

Current `session-pi` state:
- No CP API for branching, switching session files, or exporting transcripts.

Gap impact:
- Cannot implement “undo”, explore alternatives, or export session artifacts.

---

## 5. Config Patching Gaps

### 5.1 No runtime model changes
Impact:
- Cannot upgrade/downgrade model mid-session without restart semantics.

### 5.2 No runtime thinking level changes
Impact:
- Cannot increase/decrease reasoning effort dynamically.

### 5.3 No runtime tool changes
Impact:
- Cannot add/remove tools mid-session (outside of a restart workflow).

### 5.4 No settings hot reload
Impact:
- Cannot adjust queue mode, retry, compaction settings at runtime.

---

## 6. Policy Engine Gaps

### 6.1 No policy abstraction
Impact:
- No reusable, testable governance rules; enforcement is ad-hoc.

Required capability:
```ts
const policy = {
  tools: {
    deny: ['Bash'],
    requireApproval: ['Write', 'Edit'],
    inputValidation: [{ tool: 'Bash', rules: [{ path: 'command', notPattern: 'rm -rf' }] }]
  },
  guardrails: { maxTokensPerRun: 100000, maxToolCallsPerRun: 50 }
};
await session.attachPolicy(policy);
```

### 6.2 No guardrails
Impact:
- No limits on runaway sessions (cost/time/tool loops).

---

## 7. Observability Gaps

### 7.1 No run tracking
Impact:
- No run-level aggregation (timing, tool counts, token usage, block rates).

### 7.2 No admin-focused real-time stream
Impact:
- No filtered admin subscription surface (beyond gateway streams).

### 7.3 No metrics aggregation
Impact:
- No session metrics endpoint for operators.

---

## 8. Gap priority matrix

| Gap | Business impact | Implementation effort | Priority |
|-----|------------------|-----------------------|----------|
| Prompt observability | High (debug/audit) | Medium | **P0** |
| Tool pre-gating | High (security) | Medium | **P0** |
| Prompt mutation | High (flexibility) | Medium | **P1** |
| Pause/resume | Medium (ops) | Low | **P1** |
| Compaction control | Medium (cost/quality) | Low | **P1** |
| Config patching | Medium | Medium | **P2** |
| Policy engine | Medium | High | **P2** |
| Branch/switch/export | Low/UX | Medium | **P3** |
| Metrics/observability | Medium (ops) | Medium | **P2** |

---

## 9. Conclusion

`session-pi` currently uses only a small fraction of the PI harness’ runtime control surface:
- **Visibility gaps**: CP cannot see prompt composition, history, or metrics.
- **Control gaps**: CP cannot pause/patch/gate at runtime.
- **Policy gaps**: CP cannot enforce consistent rules or guardrails.

These are addressable by adding a prompt context builder, interception layer, runtime patch store, and tool
wrapping that blocks pre-execution on CP permission decisions.

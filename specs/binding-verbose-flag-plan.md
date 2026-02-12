# Plan: Add `verbose` flag to gateway bindings

## Context

Gateway bindings link conversations to projects. Currently, all bindings render full verbose output (tool calls, streaming progress, status lines). The user wants a per-binding `verbose` flag so that `verbose=false` bindings show only the final LLM response text.

## Approach

Add an optional `verbose?: boolean` field to `Binding`. When `false`, the Discord gateway skips progress/queued renders and shows only the assistant message on final. Default is verbose (undefined/true). Verbosity is resolved **per-run** at input time (not per-project), so two bindings on the same project with different verbose settings render correctly in isolation.

## Changes

### 1. Shared types & schemas

**`packages/shared/src/types.ts`** — Add to `Binding` interface:
```typescript
verbose?: boolean;
```

**`packages/shared/src/schemas/ws.ts`** — Add to `BindingSchema`:
```typescript
verbose: z.boolean().optional(),
```

### 2. DB migration

**New file: `packages/control-plane/src/db/migrations/032-binding-verbose.ts`**
```sql
ALTER TABLE bindings ADD COLUMN verbose INTEGER;
```
NULL = default (verbose). Register in `migrations/index.ts`.

### 3. Project repository

**`packages/control-plane/src/db/repositories/project-repository.ts`**
- Add `verbose: number | null` to `BindingRow`
- In `bindingRowToBinding()`: map `row.verbose` to `binding.verbose`
- In `upsertBinding()`: add `verbose` column to INSERT (13 columns)

### 4. Discord gateway — BindingIndex

**`packages/gateway-discord/src/bindings.ts`** — Add method to look up full binding:
```typescript
getBindingFor(conversation): Binding | undefined
```
Follows same thread→channel fallback logic as `getProjectIdFor`. Refactor `getProjectIdFor` to use it internally.

### 5. Discord gateway — Run-scoped verbosity

**`packages/gateway-discord/src/app.ts`** — Resolve verbose at input time, carry it per-run:

**5a. Track verbose per run.** Extend `runMessages` and `runDeferred` tracking maps to include a `verbose` field:
```typescript
// runDeferred entry gains: verbose: boolean
// runMessages entry gains: verbose: boolean
```

**5b. At message input time** (MessageCreate handler, ~line 609), after resolving the binding via `bindings.getProjectIdFor(convo)`, also resolve the full binding via `bindings.getBindingFor(convo)` and extract `verbose`:
```typescript
const binding = bindings.getBindingFor(convo);
const verbose = binding?.verbose !== false; // default true
```
Store `verbose` on the pending message entry so it flows to `runDeferred`.

**5c. In the onRunQueued callback** (~line 381), propagate `verbose` from the matched pending entry to `runDeferred`.

**5d. In the render callback** (~line 159), read `verbose` from `runDeferred`/`runMessages` for the run:
- If `!verbose && (phase === 'progress' || phase === 'queued')`: skip render
- If `!verbose && phase === 'final'`: render only assistant message text (with fallback, see below)
- Permission and error phases always render fully
- **External runs** (no originating binding): default to `verbose=true`

**5e. Empty assistant message fallback.** When `verbose=false` and `phase === 'final'`, if `run.assistantMessage` is empty/undefined, fall back to the full verbose frame rendering rather than showing nothing.

### 6. CLI

**`packages/cli/src/index.ts`** — Add `--no-verbose` option to `bind discord` command. Sets `verbose: false` on the binding.

### 7. Admin UI types (minor)

**`packages/admin-ui/src/types/api.ts`** — Add `verbose?: boolean` to `Binding`
**`packages/admin-ui/src/lib/api-schemas.ts`** — Add `verbose: z.boolean().optional()` to `BindingSchema`

## Verification

1. `just build` — verify all packages compile
2. `just test` — run existing tests
3. Manual: create a binding with `verbose=false` via CLI, send a message, confirm only final response appears
4. Manual: create a binding without `--no-verbose`, confirm existing verbose behavior unchanged
5. Integration test: two bindings on same project (one verbose=false, one default), verify each channel renders with correct verbosity
6. DB roundtrip test: verify bindings.verbose null/0/1 mapping through upsert→load cycle

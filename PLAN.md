# Implementation Plan: PI Feature Parity + Runtime Control

## Phase 1 - Schema + runtime API surface
- Extend `SessionBackendConfig` with a `pi` block and separate `runtimeOverrides` / `runtimePolicy`.
- Add API schemas for runtime prompt/config patching and session operations.
- Normalize legacy fields into `pi` defaults.

## Phase 2 - Runtime mutation pipeline
- Add prompt build pipeline with explicit hook stages (build → intercept → final).
- Implement `prompt.preview()` that returns the resolved prompt + component breakdown.
- Implement `prompt.patch()` with audit log and conflict safeguards.

## Phase 3 - Out-of-band control-plane agent tools
- Add CP agent tools:
  - `prompt.preview`, `prompt.patch`, `config.patchRuntime`, `session.abort/pause/resume`, `session.compact`, `session.switch/branch`.
- Add runtime policy engine with attachable interceptors.

## Phase 4 - session-pi parity upgrades
- Add pre-tool permission gating.
- Pass structured attachments (images/docs) to pi.
- Enable runtime model/tool/thinking level updates (restart if needed).

## Phase 5 - Storage + audit
- Add runtime patch log store (JSONL or SQLite).
- Add artifact + secret store for policy hooks and custom tools.

## Phase 6 - Admin UI
- Prompt inspector + diff history
- Session control panel
- Policy/Interceptor management

## Phase 7 - Tests + docs
- Test prompt interception/mutation.
- Test tool gating + runtime patches.
- Update docs and examples.

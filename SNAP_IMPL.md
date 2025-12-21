# Plan

Make connecting mid-run more robust by supporting an optional bounded replay on initial subscribe (not just reconnect), and add an off-by-default “replay last run on connect” option for watch-mode viewers.

Key semantics updates:
- **Attach mode default:** when `mode: 'attach'` and `runId` is provided, include a bounded replay for that run by default (unless explicitly disabled).
- **`last_run` definition:** “last run” means the **most recently completed** run.

## Requirements
- A viewer joining mid-run can reconstruct enough context to render “what’s happening now” (messages/tools/permissions) without requiring a prior `since.seq`.
- **Attach mode** should be robust by default (bounded replay for the attached `runId` on first connect).
- **Watch mode** should remain lightweight by default (no replay unless explicitly requested).
- Add an option to replay the **most recently completed** run on connect (**off by default**).
- Keep replay bounded (size + time), ordered, and safe to apply multiple times (dedupe by `seq`).
- Backwards compatible with existing gateways/clients.

## Scope
- In:
  - Control plane snapshot/replay behavior (`EventHub.buildSnapshot`)
  - Run summary/history availability for “most recently completed” selection (bounded)
  - Protocol/schema updates for replay-on-connect options
  - Gateway-terminal + gateway-discord plumbing (default off for watch-mode)
  - Integration tests covering late-join replay behavior
- Out (later phase):
  - Unlimited/full-history replay for arbitrarily old runs (requires persistence beyond the in-memory cache)

## Files and entry points
- `packages/control-plane/src/event-hub.ts`
- `packages/control-plane/src/run-manager.ts`
- `packages/shared/src/events.ts`
- `packages/protocol/src/session-events.ts`
- `packages/gateway-terminal/src/hooks/useSessionEventsConnection.ts`
- `packages/gateway-discord/src/session-events-manager.ts`
- `tests/integration/session-events-subscribe.test.js` (+ a focused replay-on-connect test)

## Data model / API changes
Extend `GatewaySessionSubscribe` with an optional replay request for initial subscribe:
- `replayOnConnect?: {`
  - `scope: 'focused_run' | 'last_run_completed' | 'run'`
  - `runId?: string` (required when `scope: 'run'`)
  - `maxEvents?: number` (optional client hint; CP enforces its own caps)
- `}`

Attach-mode default policy:
- If `mode: 'attach'` and `runId` is provided and `replayOnConnect` is **unset**, behave as if `replayOnConnect: { scope: 'run', runId }`.
- Provide an escape hatch to disable, e.g. `replayOnConnect: { scope: 'run', runId, maxEvents: 0 }` or a dedicated `disableReplayOnConnect?: boolean` (pick one for clarity).

(Optional) Extend `SessionEventsSnapshot` with replay metadata so clients can surface partial replay:
- `replayInfo?: { truncated: boolean; oldestSeq?: number }`

## Action items
[ ] Define the wire contract precisely (new fields, defaulting rules, disable escape hatch).
[ ] Add bounded per-project run history in `RunManager` so the CP can identify the most recently completed run (and still include active/queued/awaiting runs as today).
[ ] Implement replay selection in `EventHub.buildSnapshot`:
  - If `since.seq` is present: keep current “missed since seq” behavior.
  - Else if attach mode default applies: include replay entries for that `runId` from cache (bounded).
  - Else if `replayOnConnect.scope === 'last_run_completed'`: choose most recently completed runId and replay cached events for it (bounded).
  - Else if `replayOnConnect.scope === 'focused_run'`: pick `focusedRunId` as today and replay cached events for that run (bounded).
[ ] Gateway-terminal: add a user-facing or config-level toggle to request `replayOnConnect: { scope: 'last_run_completed' }` in watch mode (default off); keep attach behavior default-on.
[ ] Gateway-discord: add config toggle for watch-mode replay-last-run-on-connect (default off).
[ ] Ensure client-side dedupe: ignore events where `seq <= lastSeq` so overlap between snapshot replay and subsequent live events is harmless.
[ ] Add integration tests:
  - Default watch subscribe has no replay on first connect.
  - Attach subscribe returns replay by default (bounded), and applying replay+live yields no duplicates.
  - Watch subscribe with replay-last-run-completed returns replay entries for that run (or emits a notice if unavailable).

## Testing and validation
- `npm test` (at minimum new/updated `tests/integration/session-events-subscribe.test.js` and/or a new `session-events-replay-on-connect.test.js`)
- Manual:
  - Start a run; join mid-run in attach mode; confirm transcript/tool state continuity from replay.
  - In watch mode, toggle replay-last-run-completed; confirm it replays the prior completed run only.

## Risks and edge cases
- Cache is bounded (`MAX_EVENTS_PER_PROJECT = 100`, `MAX_EVENT_AGE_MS = 10m`): replay may be empty or partial.
  - Decide whether to emit a `notice` event when requested replay is unavailable/truncated.
- Events without `runId` won’t be included in per-run replay unless explicitly allowed.
- “Most recently completed” requires CP to retain a small completion history; current `getRunSummaries` appears to only include queued + active runs.
- Ordering/deduplication: ensure replay entries are emitted in ascending `seq` and clients ignore older `seq`.

## Open questions
- Should watch-mode `focused_run` replay be supported at all, or only explicit `run`/`last_run_completed`?
- What should happen when there is no completed run yet (requested `last_run_completed`)—return empty replay vs. emit `notice`?


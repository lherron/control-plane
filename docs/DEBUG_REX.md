# Debug Rex — Blaster escalation output missing (dnd-friends)

Date: 2025-12-29

## What user asked
Run e2e escalation to Blaster in dnd-friends and see Blaster summarize `CLAUDE.md`.

## Symptoms
- Master escalates, run starts, then immediately completes via `Stop` hook.
- Discord shows only Blaster status card (rendered from run status), no assistant content summary.
- `admin/runs/<runId>` has no `response` content.

## Current hypothesis
Pi session events are missing `message_update` (text deltas) and `message_end` content, so `run.finalOutput` never gets set. Runs complete via `Stop` hook without assistant output.

## Key IDs / recent runs
- runId `6c86a5ce-6485-4045-ab91-630c0fbd4926` (Dec 29 00:05 UTC): Master action=escalate, run completed, no output.
- runId `8272d89b-adcf-49c9-bf57-cd727c7758b9` (Dec 29 00:00 UTC): action=mixed, same behavior.
- runId `574b1bce-e6d8-485a-87cf-a4f71edb8423` (Dec 29 00:19 UTC): action=escalate, run completed, no output.
- Recording attempt `77398a25-4b94-4103-bd2e-878a6dbe8c4f` produced `eventCount: 0`.

## Findings
- `dnd-friends` project exists in `~/.rex/state/projects.json` with `rootDir: /Users/lherron/projects/dnd-friends`, `sessionBackend.kind: pi`, `sidecar: { enabled: true, mode: "rules" }`.
- Binding: channel `1452036862813409310` -> project `dnd-friends` (see `~/.rex/state/bindings.json`).
- `Master` responds/escalates correctly (ledger and logs show `master.decision`).
- CP log shows run starts, emits `message_start`/`message_end` events with no `message_update` events for these runs.
- `pi-session` logs show failures loading additionalTools from `/Users/lherron/projects/rex-rearch/.pi/extensions/...` (paths don’t exist).
- `~/.rex/state/pi/dnd-friends.jsonl` last modified **Dec 21**, not updated during new runs.

## Root cause identified & fix attempted
- **Bug identified:** pi event adapter expected `assistantMessageEvent.text`, but pi-coding-agent emits `assistantMessageEvent.delta`. This prevented text deltas from being captured.
- **Fix applied:** `packages/session-pi/src/event-adapter.ts` now reads `assistantMessageEvent.delta` and handles `text_end` content.
  - Patched `PiAssistantMessageEvent` type to include `delta` and `content`.
  - In `mapMessageUpdate`, use `delta ?? text` for `text_delta`, and map `text_end` content into `contentBlocks`.
- Built + restarted (`npm run build`, `just restart`).
- **Result:** Still no `message_update` events for new run; output still missing.

## Additional notes
- When querying Discord messages with virtu token, message content is empty (no Message Content intent). Using master bot token shows real content. (Earlier false “blank response” issue resolved.)
- dnd-friends has `.claude/settings.local.json` (permissions), but no `.pi` directory.
- Pi AgentSession fails early if no API key model, but no explicit error in logs; however runs complete instantly via `Stop` hook.

## Relevant files
- `packages/session-pi/src/event-adapter.ts` (patched to read `assistantMessageEvent.delta`).
- `packages/control-plane/src/run-manager.ts` (sets `finalOutput` on `message_end` only).
- `packages/session-pi/src/pi-session.ts` (emits `Stop` on `agent_end`, subscribes to AgentSession events).
- `packages/gateway-discord/src/session-events-manager.ts` (renders run status + assistantMessage).

## Commands used
- `just restart`
- `./scripts/virtu-send.sh --channel 1452036862813409310 "Use shell to read ..."`
- `curl -s -H "x-cp-token: dev" http://127.0.0.1:18420/debug/ledger?tail=...`
- `curl -s -H "Authorization: Bot $MASTER_TOKEN" https://discord.com/api/v10/channels/.../messages?limit=...`
- `curl -s -H "x-cp-token: dev" http://127.0.0.1:18420/admin/runs/<runId>`

## Open questions / next steps
- Why are pi AgentSession `message_update` events not emitted at all for dnd-friends runs (post-fix)?
- Is AgentSession failing earlier due to missing model/API key, causing immediate Stop without any assistant content?
- Verify model selection and API key resolution in pi session (check `pi-coding-agent` model registry and auth storage).
- Check if `hook_event_name: Stop` is being emitted from elsewhere without `agent_end` content.
- Consider adding explicit logging of AgentSession events in `packages/session-pi/src/pi-session.ts` to confirm whether message deltas occur.

# Debugging Playbook (Swift Gateway + pi backend)

This is the **minimal-but-complete** workflow for debugging runtime issues.

## 0) Always capture these IDs
- `gatewayId`
- `projectId`
- `sessionId` (if threaded)
- `runId`
- timestamp window (UTC)

Most CP logs include these in `trace`.

## 1) CP health + connectivity
```bash
# CP health + active run summary
curl -s -H "x-rex-token: $REX_TOKEN" http://127.0.0.1:7420/admin/status

# Connected gateways
curl -s -H "x-rex-token: $REX_TOKEN" http://127.0.0.1:7420/admin/gateways
```

Look for CP log events:
- `cp.ws.conn.open`, `cp.ws.conn.authed`, `cp.ws.conn.replaced`, `cp.ws.conn.auth_fail`.

## 2) Subscription + event flow
```bash
# Confirm session streams and run summary
curl -s -H "x-rex-token: $REX_TOKEN" \
  "http://127.0.0.1:7420/admin/runs?projectId=<projectId>"

# Session-scoped SSE stream (EventSource-style)
curl -N "http://127.0.0.1:7420/admin/sessions/<sessionId>/events/stream?token=$REX_TOKEN"
```

CP log signals:
- `event-hub.subscribe` -- gateway subscribed
- `event-hub.emit` -- events emitted (with `seq`)

Common cause: wrong `streamId` or no subscribe.

## 3) Run-level inspection
```bash
# Single run detail
curl -s -H "x-rex-token: $REX_TOKEN" \
  http://127.0.0.1:7420/admin/runs/<runId>
```

Key statuses:
- `queued` -> not yet started (per-session queue)
- `injecting` -> CP starting backend
- `running`
- `awaiting_permission` -> waiting for gateway action
- `completed|failed|cancelled`

## 4) Ledger (recent actions)
```bash
# Recent ledger entries
curl -s -H "x-rex-token: $REX_TOKEN" \
  "http://127.0.0.1:7420/debug/ledger?tail=200"

# Or via CLI
rex tail-ledger
```

Ledger events are **not full session events**; they show only core CP actions.

## 5) Recordings (for reproducible debugging)
```bash
# Start recording hooks for a project
curl -s -H "x-rex-token: $REX_TOKEN" -X POST \
  http://127.0.0.1:7420/debug/recordings/start \
  -d '{"projectId":"<projectId>","name":"debug-<timestamp>"}'

# Stop recording
curl -s -H "x-rex-token: $REX_TOKEN" -X POST \
  http://127.0.0.1:7420/debug/recordings/stop \
  -d '{"projectId":"<projectId>"}'

# List recordings
curl -s -H "x-rex-token: $REX_TOKEN" http://127.0.0.1:7420/debug/recordings
```

Recordings write to `REX_STATE_DIR/recordings/<recordingId>/events.jsonl`.

## 6) Common symptoms -> likely causes

**WS connects but no events**
- No `event-hub.subscribe` log -> subscribe never sent or wrong projectId.
- Wrong `streamId` (should be `main` or a valid `sessionId`).

**Run stuck in `queued`**
- Another run in same session still active.
- Backend start failed -> check `run.start.failed` in CP logs.

**Run stuck in `awaiting_permission`**
- Gateway didn't send `gateway.session.action` or actionId mismatch.
- Check for `permission_request` events + `perm.decision` ledger entries.

**Input ignored or routed to wrong project**
- Check `bindings` (`GET /admin/bindings` or `REX_STATE_DIR/bindings.json`).
- Confirm `conversation` fields (workspace/channel/thread) match the binding.

**Missing tool output**
- For pi backend, tools execute in trusted mode; permission events may appear after tool execution.
- Check pi session JSONL for tool results (see `logs-and-state.md`).

**Duplicate output**
- Likely resubscribe replay or duplicate render pass; verify `seq` ordering and idempotent handling.

## 7) Log grep hints (when file logs enabled)
If `REX_LOG_DIR` is set:
- `control-plane` logs: `REX_LOG_DIR/control-plane/YYYY-MM-DD.jsonl`
- Useful event names to grep:
  - `cp.ws.conn.*`
  - `event-hub.subscribe`, `event-hub.emit`
  - `run.enqueue`, `run.state`, `run.start.failed`

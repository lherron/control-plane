# REX Gateway Protocol Overview

This document is a concise, implementation-focused guide for building a new Rex gateway renderer.
It covers the WebSocket protocol, required message types, session subscription model, and the
minimum behaviors needed to render output and handle permissions.

If you need concrete types, see:
- `packages/shared/src/events.ts` (session events and WS payloads)
- `packages/shared/src/types.ts` (core types)
- `packages/gateway-core/src` (WS client + envelope helpers)

---

## Architecture Context

Rex splits responsibilities:
- **Gateway**: UI-specific renderer (Discord, terminal, etc.). Receives session events, renders UI,
  and sends user input + action clicks back to the Control Plane (CP).
- **Control Plane (CP)**: Orchestrates sessions/runs, handles permissions, and emits events.
- **Session backend**: Produces hook + message events (pi, agent-sdk, playback).

Gateways are *event consumers* with a small set of *event producers* (input + actions).

---

## Transport & Envelope

All gateway/CP traffic uses JSON envelopes over WebSocket.

Envelope shape (simplified):
```json
{
  "v": 1,
  "id": "uuid",
  "ts": 1700000000000,
  "type": "gateway.hello",
  "trace": { "gatewayId": "gw-1", "projectId": "rex-rearch" },
  "payload": { "..." : "..." }
}
```

Notes:
- `type` is the message type (see below).
- `payload` is the message body for that type.
- `trace` is optional, but CP often uses it in logs.

---

## Authentication / Handshake

Gateway must send `gateway.hello` immediately after connection.

```json
{
  "type": "gateway.hello",
  "payload": {
    "gatewayId": "discord-main",
    "kind": "discord",
    "capabilities": {
      "supportsEdits": true,
      "supportsButtons": true,
      "supportsReactions": true,
      "maxMessageChars": 2000
    },
    "authToken": "dev"
  }
}
```

CP replies with `cp.hello` (no payload requirements besides auth success).

If auth fails, CP closes the socket (code 4003).

---

## Subscribing to Session Events

Gateways subscribe to a project stream using `gateway.session.subscribe`.
Legacy alias: `spaceId` is still accepted in payloads but deprecated.

```json
{
  "type": "gateway.session.subscribe",
  "payload": {
    "projectId": "rex-rearch",
    "mode": "watch",
    "streamId": "main",
    "wantSnapshot": true
  }
}
```

Modes:
- `watch`: receive all runs for the stream.
- `attach`: receive events only for a specific runId.

Streams:
- `main`: project-level stream (all sessions).
- `<sessionId>`: session-specific stream (only events for that session).

CP replies with `cp.session.subscribe.ack`:
```json
{
  "type": "cp.session.subscribe.ack",
  "payload": {
    "projectId": "rex-rearch",
    "mode": "watch",
    "streamId": "main",
    "snapshot": { "seq": 42, "runs": [ ... ] }
  }
}
```

After that, CP sends `cp.session.event` envelopes:
```json
{
  "type": "cp.session.event",
  "payload": {
    "projectId": "rex-rearch",
    "runId": "run-123",
    "streamId": "main",
    "seq": 43,
    "event": { "type": "run_queued", ... }
  }
}
```

Use `seq` for replay/resync (`since.seq` in subscribe request).

---

## Session Events (Core)

Events are under `RexSessionEvent`. Most gateways only need:

Run lifecycle:
- `run_queued`
- `run_started`
- `run_completed`
- `run_failed`
- `run_cancelled`

Agent lifecycle:
- `agent_start`, `agent_end`
- `turn_start`, `turn_end`

Messages:
- `message_start`, `message_update`, `message_end`

Tools:
- `tool_execution_start`
- `tool_execution_update`
- `tool_execution_end`

Permissions:
- `permission_request`
- `permission_decision`

See full schemas in `packages/shared/src/events.ts`.

---

## Rendering Basics

Minimal rendering logic:

1) On `run_queued`/`run_started`, show a new "run" in UI.
2) On `message_*`, render assistant/user content.
3) On `tool_execution_*`, render tool progress and results.
4) On `run_completed`/`run_failed`/`run_cancelled`, finalize the run view.

Content blocks:
```json
{ "type": "text", "text": "..." }
{ "type": "image", "data": "<base64>", "mimeType": "image/png" }
{ "type": "media_ref", "url": "http://...", "filename": "foo.png" }
{ "type": "tool_use", "id": "tool-1", "name": "Bash", "input": { ... } }
{ "type": "tool_result", "tool_use_id": "tool-1", "content": "..." }
```

`message_update` can stream text deltas (optional for renderer).

---

## Sending User Input

Gateways create runs by sending `gateway.session.input`:
```json
{
  "type": "gateway.session.input",
  "payload": {
    "projectId": "rex-rearch",
    "content": "Hello",
    "conversation": {
      "kind": "discord",
      "workspaceId": "123",
      "channelId": "456",
      "threadId": "789"
    }
  }
}
```

Optional fields:
- `sessionId`: force the input into a specific CP session.
- `inputKind`: `message` (default) or `command`
- `command`: `{ name: "session clear", args: "..." }`
- `attachments`: file/url references

---

## Permissions (Action Handling)

When CP emits `permission_request`, a gateway should render Approve/Deny UI and respond with
`gateway.session.action`.

Permission event:
```json
{
  "type": "permission_request",
  "requestId": "abcd1234",
  "runId": "run-123",
  "toolUseId": "tool-1",
  "toolName": "Bash",
  "toolInput": { "command": "ls" },
  "actions": [
    { "id": "perm:abcd1234:allow", "kind": "approve", "label": "Approve" },
    { "id": "perm:abcd1234:deny", "kind": "deny", "label": "Deny" }
  ],
  "requestedAt": 1700000000000
}
```

Gateway response:
```json
{
  "type": "gateway.session.action",
  "payload": {
    "projectId": "rex-rearch",
    "runId": "run-123",
    "actionId": "perm:abcd1234:allow",
    "actor": "user",
    "at": 1700000000500
  }
}
```

Use the `actions[]` from the event as the source of truth for button IDs.

---

## Reconnect & Resync

On reconnect, send `gateway.session.subscribe` with `since.seq` set to the last seen sequence
to fetch missed events. If `wantSnapshot` is true, CP includes a snapshot with minimal run info.

---

## Error Handling

If CP receives a bad request, it sends:
```json
{ "type": "cp.error", "payload": { "code": "bad_request", "message": "..." } }
```

Gateways should log and continue unless the socket is closed.

---

## Minimal Gateway Checklist

- Open WebSocket to CP
- Send `gateway.hello` with correct `authToken`
- Subscribe with `gateway.session.subscribe`
- Render:
  - run lifecycle events
  - user/assistant messages
  - tool events
  - permission requests
- Send `gateway.session.input` for user prompts
- Send `gateway.session.action` for permission decisions
- Reconnect + resubscribe with `since.seq`

---

## Example Flow (Happy Path)

1) Gateway connects + authenticates
2) Subscribes to `main` stream
3) User sends input → gateway sends `gateway.session.input`
4) CP emits `run_queued`, `run_started`, `message_start`, `message_end`
5) CP emits tool events + message updates
6) CP emits `run_completed`

---

## Notes for New Renderers

- Renderers are free to ignore low-priority events.
- `message_update` streaming is optional; many gateways only render `message_end`.
- For threaded backends, subscribe to a session stream (`streamId = sessionId`) to isolate output.
- Gateways should never mutate CP state except via `gateway.session.input` and
  `gateway.session.action`.

# GW_LOGGING.md — Gateway logging plan (Discord + future gateways)

This doc focuses on **gateway-side** logging (Discord today, Slack/terminal later) plus a small
amount of CP-side WS transport logging that’s necessary to debug gateway issues end-to-end.

It complements `LOGGING_PLAN.md` without changing the global logging schema.

---

## 1) Goals

- Diagnose the most common gateway failures quickly:
  - WS connect/auth issues
  - binding misses / wrong project routing
  - Discord API permissions/rate limits
  - render/edit/delete failures
  - missing acks / stuck permission dialogs
- Preserve privacy: do **not** log message content by default (log lengths + stable ids).
- Provide **correlation keys** to stitch GW ↔ CP ↔ run/session logs.

---

## 2) Required correlation fields (trace discipline)

Gateway logs should always include as many of these as are available:

- `gatewayId`
- `projectId` (after binding resolution)
- `runId` (for actions + renders)
- `uiId` (Discord message id used as UI handle)
- `channelId` / `threadId`
- `discordMessageId` (incoming message), `discordInteractionId` (button press)
- `env.id` (WS envelope id) + `env.type`

Do **not** include raw user text unless `REX_LOG_SENSITIVE=1`.

---

## 3) Event taxonomy (gateway)

Event keys are suggested; use the repo-wide `LogEvent` shape from `LOGGING_PLAN.md`.

### 3.1 Process + config

- `gw.start`
  - data: `{ gatewayId, kind, version?, cpWsUrl, consulPrefix? }`
- `gw.ready`
  - data: `{ gatewayId, discordUserTag, intents? }`

### 3.2 WebSocket lifecycle (client side)

- `gw.ws.connect_attempt`
  - data: `{ url }`
- `gw.ws.open`
- `gw.ws.close`
  - data: `{ code, reason }`
- `gw.ws.error`
  - err: websocket error

Optional (debug-only):
- `gw.ws.rx` / `gw.ws.tx`
  - data: `{ envType, envId, sizeBytes, trace?: { projectId, runId } }`

### 3.3 Binding state + routing

- `gw.bindings.snapshot`
  - data: `{ count, boundChannelCount }`
- `gw.binding.hit`
  - data: `{ conversationKey, projectId, matched: 'thread'|'channel' }`
- `gw.binding.miss` (warn)
  - data: `{ conversationKey, guildId, channelId, threadId }`

### 3.4 Incoming user messages (Discord)

- `gw.discord.msg.received`
  - data: `{ guildId, channelId, threadId, authorId, messageId, len, attachmentCount, isCommand }`
- `gw.discord.msg.ignored`
  - data: `{ reason: 'bot'|'dm'|'unbound'|'empty', ...ids }`
- `gw.discord.msg.placeholder_sent`
  - data: `{ uiId, channelId, threadId }`
- `gw.input.sent`
  - data: `{ projectId, uiId, inputKind, len, attachmentCount }`

### 3.5 Button/interaction actions (permissions + other actions)

- `gw.discord.action.received`
  - data: `{ customId, projectId, runId, uiId, userId }`
- `gw.action.sent`
  - data: `{ actionId, projectId, runId, uiId }`
- `gw.discord.action.defer_ok` / `gw.discord.action.defer_fail`

### 3.6 Rendering + ack behavior

On `cp.render`:
- `gw.render.received`
  - data: `{ projectId, runId, uiId, phase, mustAck }`

On successful Discord output:
- `gw.discord.render.ok`
  - data: `{ projectId, runId, uiId, phase, chunks, edited: boolean, sentExtraCount }`

On failure:
- `gw.discord.render.fail` (error)
  - data: `{ projectId, runId, uiId, phase }`
  - err: exception

If `mustAck`:
- `gw.ack.sent`
  - data: `{ ackOf: envId, projectId, runId, uiId }`
- `gw.ack.fail` (warn)

### 3.7 CP-directed “send” + “delete”

On `cp.send`:
- `gw.discord.send.ok|fail`
  - data: `{ channelId, threadId, targetId, len }`

On `cp.delete`:
- `gw.discord.delete.ok|fail`
  - data: `{ channelId, uiId }`

### 3.8 Discord API error classification (very useful)

Whenever a Discord API call fails, classify it:

- `gw.discord.forbidden` (warn): missing perms (HTTP 403)
- `gw.discord.not_found` (info/warn): message/channel missing (HTTP 404)
- `gw.discord.rate_limited` (warn): 429
- `gw.discord.invalid_request` (warn): 4xx other than 403/404/429
- `gw.discord.server_error` (warn/error): 5xx

Data should include:
- `{ httpStatus, discordCode?, route: 'send'|'edit'|'delete'|'fetch', channelId, uiId? }`

---

## 4) CP-side WS transport logging (GatewayServer)

These are critical for debugging GW issues; they belong in `@rex/control-plane`:

- `cp.ws.conn.open` (debug/info)
- `cp.ws.conn.hello_missing` (warn; when auth timer closes 4001)
- `cp.ws.conn.auth_fail` (warn; 4003 unauthorized)
- `cp.ws.conn.replaced` (info; when same gatewayId connects again)
- `cp.ws.conn.close` (info; include `{ gatewayId?, code, reason }`)
- `cp.ws.rx.bad_request` (warn; parse/validation failures; include `env.type` if available)

Sending:
- `cp.ws.tx.render` / `cp.ws.tx.send` / `cp.ws.tx.delete` (debug; include `{ gatewayId, projectId, runId, envId, mustAck? }`)

Ack tracking (recommended):
- `cp.ws.ack.rx` (debug/info)
- `cp.ws.ack.timeout` (warn; include `{ gatewayId, envId, projectId, runId, ageMs }`)

---

## 5) Metrics worth computing from logs (no new infra required)

From GW logs:
- **First render latency**: `gw.discord.msg.placeholder_sent.ts` → first `gw.discord.render.ok` for same `uiId`
- **Render spam**: count `sentExtraCount` per run (chunking) and per channel
- **Permission UX latency**: `gw.discord.action.received.ts` → `gw.action.sent.ts` (and CP’s `perm.decision`)
- **Discord API health**: rate of `forbidden/not_found/rate_limited`

From CP logs:
- **Ack latency**: `cp.ws.tx.render.ts` → `cp.ws.ack.rx.ts`
- **Gateway disconnect impact**: disconnects during active runs

---

## 6) Minimal instrumentation checklist (Discord gateway)

If you only add a small set first, prioritize:

- `gw.ws.open/close/error` (connectivity)
- `gw.bindings.snapshot` + `gw.binding.miss` (routing)
- `gw.discord.msg.received` + `gw.input.sent` (ingress)
- `gw.render.received` + `gw.discord.render.ok/fail` (egress)
- `gw.discord.forbidden/rate_limited` (ops)
- `gw.ack.sent` (and CP-side `cp.ws.ack.rx/timeout` if `mustAck` is used)


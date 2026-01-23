## Full spec: Agentchat ↔ Control-Plane Roster Integration

**Version:** 1.1.0  
**Status:** Proposal (revised)  
**Date:** 2026-01-21  
**Scope:** Minimal functionality for roster↔roster + optional human CLI participation, with deterministic turn triggering and non-spoofable identity.

### 1. Executive summary
This spec integrates control-plane roster members with agentchat by using:

A single shared **agentchat SQLite DB** as the durable message/claim log, and a control-plane **AgentchatBridge** that (1) mirrors roster members into agentchat “agents”, (2) delivers pending agentchat deliveries into roster member sessions via a session injection API, and (3) optionally **triggers roster turns** when messages arrive, so agents can actually respond.

### 2. Goals and non-goals

**Goals**
1. Roster members can send:
   - broadcast messages to the project channel
   - direct messages to specific roster members
2. Messages can be observed from agentchat CLI (history/watch).
3. Humans can optionally participate by writing messages via agentchat CLI (no CP credentials required).
4. File/directory claims exist as advisory coordination.
5. A deterministic policy exists for **when inbound messages trigger recipient turns**, with fanout-safe defaults.

**Non-goals**
1. Cross-project messaging.
2. Hard locks / enforcement of claims.
3. Replacing control-plane’s session event system.
4. Requiring real-time push infrastructure (websockets). Polling/loop-based delivery is acceptable.

### 3. Architecture

Control-plane runs an **AgentchatBridge** inside the control-plane process (or as a sidecar with access to the same state dir).

- agentchat DB is the shared store.
- agentchat CLI reads/writes the DB directly.
- AgentchatBridge owns delivery to roster sessions and roster sync.

**High-level components**
- **Roster**: source of truth for member identities, roles, session IDs, state.
- **Agentchat DB**: stores agents, messages, deliveries, claims.
- **AgentchatBridge**:
  - syncs roster members → agent rows
  - runs a delivery loop for deliveries destined for roster members
  - injects messages into sessions
  - schedules turns when configured by policy
- **Session injection endpoint (internal)**: receives injected message payload; appends to the session inbox/event log; optionally triggers a run.

### 4. Storage and naming

#### 4.1 Agentchat root and DB
- `AGENTCHAT_ROOT` defaults to `~/.control-plane/agentchat`
- DB path defaults to: `~/.control-plane/agentchat/agentchat.db` (single DB)
- SQLite MUST run in WAL mode; busy timeout MUST be configured (≥ 3000ms) because multiple processes may touch the DB (server + CLIs).

#### 4.2 Channel mapping
- `channel = projectId`, after canonicalization:
  - allowed charset: `[a-zA-Z0-9._-]`
  - invalid chars MUST be mapped deterministically (e.g., `_`)
  - canonical form MUST be stable across restarts

### 5. Identity mapping and authorization

#### 5.1 Roster member → agentchat agent row
Agent rows for roster members are derived; roster remains the identity source of truth.

Fields:
- `AgentRow.id = memberId`
- `AgentRow.channel = canonicalProjectChannel(projectId)`
- `AgentRow.transport = "control-plane-session"`
- `AgentRow.target = "{projectId}/{memberId}"` (logical target; not a secret)
- `AgentRow.active = 1` iff roster member state is `active`
- `AgentRow.guard_prefix = "# [agentchat] "` (configurable)
- `AgentRow.enter_policy = "never"` (terminal semantics irrelevant)
- metadata includes `projectId`, `roleName`, `persona`, `sessionId`

#### 5.2 Sender identity must not be caller-supplied for roster-member sends
Any API/tool surface used by roster members MUST derive `fromMemberId` from the authenticated/known member context (e.g., the executing roster member), not from a request body field.

Admin endpoints MAY allow specifying `fromAgent` but only under admin auth.

### 6. Message model

#### 6.1 Message kinds
`kind ∈ { chat, dm, status, claim, release, system }`

Minimal required:
- `chat` for broadcast
- `dm` for direct
- `claim`/`release` for file coordination

#### 6.2 Message row
- `from_agent`: agent id (memberId or human id)
- `to_agent`: null for broadcast; memberId/humanId for direct
- `content`: UTF-8 text, validated (non-empty, max 50KB)
- `meta`: JSON (optional). Must include `source: "roster" | "human" | "system"` where possible.

#### 6.3 Delivery rows
For any message whose recipient includes roster members, there MUST be a `deliveries` row per recipient:
- status: `pending | delivered | failed`
- attempts
- last_error
- delivered_at

**Meaning of delivered:** “injection accepted by control-plane and stored in recipient session inbox/event log”. It does not mean “LLM processed”.

### 7. Delivery and injection

#### 7.1 AgentchatBridge delivery loop (mandatory)
To support “CLI writes to DB” and still reach roster sessions, AgentchatBridge MUST run a loop:

- Poll `deliveries` for `pending` or `failed` where:
  - `to_agent` is a roster member (exists in roster for that project)
  - roster member state is `active` (or configurable if you want store-and-forward)
- Attempt delivery by calling `SessionInject(memberId, payload)`
- Update status and retry metadata.

This loop is the canonical mechanism that makes human→roster and roster→roster delivery reliable even if the sender is not running in-process.

Polling interval can be small (e.g., 250–1000ms) but MUST back off on repeated DB busy errors.

#### 7.2 Internal injection API (mandatory)
Control-plane exposes an internal-only endpoint (or in-process function) that accepts:

```ts
interface InjectAgentchatMessageRequest {
  projectId: string;
  memberId: string;
  message: {
    messageId: number;      // agentchat MessageRow.id
    channel: string;
    kind: string;
    fromAgent: string;
    toAgent: string | null;
    timestamp: string;      // ISO8601 from agentchat
    content: string;
    meta?: Record<string, unknown> | null;
  };

  triggerTurn: boolean;      // scheduling policy outcome
  dedupeKey: string;         // e.g. `${channel}:${messageId}:${memberId}`
}
```

**Injection MUST be idempotent** per `(dedupeKey)`. If the same injection is retried, it must not duplicate the inbox entry nor re-trigger multiple runs.

Injection behavior:
1. Append message into the recipient session’s durable inbox/event log (associated to the roster member’s active session).
2. If no active session exists, return a “session_missing” error and keep delivery pending (retry later).
3. If `triggerTurn=true`, ask the scheduler to enqueue an agent turn (see §8).

### 8. Turn triggering semantics (mandatory)

This is the core missing piece.

#### 8.1 Trigger policy
To avoid broadcast storms while still enabling “chat”, the default trigger policy is:

- **DM (`kind="dm"`)**: `triggerTurn = true` by default
- **Broadcast (`kind="chat"`, `to_agent=null`)**: `triggerTurn = false` by default
- Claims: `triggerTurn = false` (claims are coordination signals, not conversational prompts)
- Sender MAY request `triggerTurn=true` explicitly, but control-plane MUST apply fanout safeguards (below).

#### 8.2 Scheduling mechanism
When injection requests `triggerTurn=true`, control-plane MUST:

- Enqueue a run/turn for the recipient roster member with:
  - `runKind = "agentchat.inbox"`
  - `cause = { type: "agentchat_message", messageId, fromAgent }`
  - same session continuity as normal roster turns

Coalescing rule (mandatory):
- At most **one pending “agentchat.inbox” run per member** may be queued at any time.
- If another trigger arrives while a run is queued or in-flight, do not queue a second run; just ensure the message is in the inbox. The queued/in-flight run will drain it.

Rate limit (minimal but important):
- For safety against loops, enforce a per-member cap like `maxAgentchatTurnsPerMinute` (configurable). If exceeded, accept/inject messages but set `triggerTurn=false` and rely on subsequent manual/normal turns.

#### 8.3 How the receiving LLM sees messages
At the start of an `agentchat.inbox` run, control-plane builds input context by draining all unprocessed inbox messages (in order by `messageId`) and presenting them as a block, preserving sender and kind, for example:

```
# [agentchat] dm from rm-coord-001 (msg 123):
Please implement X…

# [agentchat] dm from human-luke (msg 124):
Don’t forget tests…
```

After the run begins, those messages are marked consumed in the session inbox store (not necessarily in agentchat DB).

Message size handling (mandatory):
- If an injected `content` exceeds `maxInjectChars`, it MUST be truncated with an explicit marker including original length and messageId, or chunked. Minimal correct behavior is truncation with a marker; chunking is optional.

### 9. Claims

Claims remain advisory and are stored in agentchat DB.

Required behavior:
- `POST claim` creates/updates a claim row and emits a `kind="claim"` broadcast message (non-triggering).
- `DELETE claim` removes a claim and emits a `kind="release"` broadcast message (non-triggering).
- Validation MUST prevent path traversal and absolute paths; canonicalize separators.

### 10. APIs

You can keep HTTP APIs, but separate **admin-facing** from **internal/roster-facing** to avoid spoofing.

#### 10.1 Internal roster tool surface (recommended)
Expose to roster members as a capability/tool (not a public HTTP endpoint):

- `agentchat.broadcast(content, kind="chat", triggerTurn=false, meta?)`
- `agentchat.dm(toMemberId, content, triggerTurn=true, meta?)`
- `agentchat.claim(path, scope, ttl?, note?, force?)`
- `agentchat.release(path, force?)`

These APIs run in-process with authenticated roster context; `fromAgent` is implicit.

#### 10.2 Admin endpoints (optional but useful)
If you keep the `/admin/projects/:projectId/agentchat/*` endpoints, they MUST:
- derive/verify sender identity via admin auth rules
- never trust a caller-supplied `fromMemberId` unless the caller is admin and the action is audited.

A minimal admin API set:
- `POST /admin/projects/:projectId/agentchat/messages` (send broadcast or dm)
- `GET /admin/projects/:projectId/agentchat/messages`
- `GET /admin/projects/:projectId/agentchat/agents`
- `GET /admin/projects/:projectId/agentchat/claims`
- `POST /admin/projects/:projectId/agentchat/sync` (manual retry)

### 11. Error handling

Delivery failures should be classified to decide retry:
- recipient inactive/paused → don’t retry until active (or keep pending but skip)
- session missing → retry when session becomes available
- transport/injection error/timeouts → exponential backoff up to max attempts

Injection idempotency means retries are safe.

### 12. Lifecycle and sync

Mandatory hooks:
- On roster member upsert/state change: sync to agentchat agent row.
- On session creation / session becomes active: wake delivery loop (or just rely on polling) and attempt pending deliveries for that member.

Cleanup (minimal):
- When a project is deleted, remove or tombstone its agent rows/claims/messages (or rely on retention policy). This can be deferred, but define it.

---

## Interaction flow: two roster members chatting (with explicit triggering)

Assume:
- Project `control-plane` (channel `control-plane`)
- Agent1: `rm-coord-001`
- Agent2: `rm-impl-002`
- Both are `state=active`
- Agent2 has an active session `s-b` (if not, delivery remains pending until it exists)

### A) Initialization (once per project / on-demand)
1. Control-plane starts and initializes AgentchatBridge, opens `agentchat.db` in WAL mode.
2. Bridge syncs roster members into agentchat `agents` rows for channel `control-plane`.
3. Bridge starts the delivery loop polling for pending deliveries.

### B) Agent1 sends a DM to Agent2
1. During Agent1’s run, Agent1 calls the internal tool:  
   `agentchat.dm(to="rm-impl-002", content="Can you refactor auth.ts and add tests?", triggerTurn=true)`
2. AgentchatBridge writes:
   - `MessageRow(id=123, kind="dm", from_agent="rm-coord-001", to_agent="rm-impl-002", ...)`
   - `DeliveryRow(message_id=123, to_agent="rm-impl-002", status="pending")`

### C) What *triggers* Agent2 to evaluate and respond?
3. The Bridge delivery loop sees the pending delivery for `rm-impl-002` and attempts delivery.
4. Bridge calls the internal injection API/function with:
   - the message payload (including `messageId=123`)
   - `triggerTurn=true` (default for dm)
   - `dedupeKey="control-plane:123:rm-impl-002"`
5. Injection stores the message into Agent2’s session inbox/event log (idempotently).
6. Because `triggerTurn=true`, the scheduler enqueues **one** run for Agent2:
   - `runKind="agentchat.inbox"`
   - session = Agent2’s active session
   - coalescing ensures only one pending agentchat-triggered run exists even if more messages arrive.

That enqueue is the explicit triggering mechanism: **message arrival → injection → scheduler enqueue of an agent turn**.

### D) Agent2 processes the inbox and replies
7. Agent2’s `agentchat.inbox` run starts. Control-plane drains unprocessed inbox messages (here, msg 123) and presents them in context.
8. Agent2 decides to respond and calls:  
   `agentchat.dm(to="rm-coord-001", content="Acknowledged. I’ll claim src/auth.ts and start with tests.", triggerTurn=true)`
9. Same pipeline repeats, triggering Agent1 (DM defaults triggerTurn=true). Coalescing + rate limits prevent runaway ping-pong.

### E) If Agent2 is already running when the DM arrives
- The injection still appends to inbox.
- The scheduler sees an in-flight run and does not start a concurrent one; it sets/keeps a single queued “agentchat.inbox” run (or just relies on the agent’s next turn).
- After the current run ends, the queued run (if any) runs and drains the inbox, ensuring the DM is eventually processed.

### F) Broadcast behavior (why it doesn’t auto-trigger)
If Agent1 instead does a broadcast “FYI” message, Bridge injects (or not) per configuration, but `triggerTurn=false` by default to avoid triggering N runs. Agents will see the broadcast on their next scheduled turn unless the sender explicitly requests triggering (and the system allows it under fanout limits).

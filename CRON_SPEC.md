# Control‑Plane Cron + Heartbeat: Full Spec (OpenClaw Mental Model, incl. Isolated Runs)

## 0) Goals, non‑goals, and assumptions

This spec defines a Control‑Plane implementation of **scheduled cron jobs** and **heartbeat-driven background automation** modeled after OpenClaw’s behavior:

- Cron jobs are persisted schedules that either:
  - enqueue **system events** into a “main” session and **wake** heartbeat, or
  - execute **isolated agent turns** in a fresh session per run and optionally deliver results.
- Heartbeat is the background “dispatcher” loop that wakes periodically and/or on demand, reads `HEARTBEAT.md` (if present), consumes pending system events, runs an agent turn, and (usually) conditionally delivers a message unless the model returns `HEARTBEAT_OK`.

Non‑goals:
- Reproducing OpenClaw’s exact transcript pruning behavior. Control‑Plane currently can’t reliably “erase” background turns from the backend transcript; we’ll instead implement strong suppression at delivery/render layers and keep internal run metadata for observability.

Assumptions (call out because they affect correctness and operability):
- **Single CP instance** is the default deployment model. If multiple CP instances share a DB, we must add explicit DB row leasing/locking semantics (outlined below) to avoid double-running jobs.
- Gateways may disconnect. CP can only deliver “announce” messages if the target gateway connection is available (current `GatewayServer.sendMessage` semantics). Webhook delivery does not depend on gateway connectivity.

---

## 1) OpenClaw mental model (mapped to Control‑Plane)

### 1.1 The three queues/lifecycles

**(A) Cron scheduler loop**
- Maintains a persisted set of cron jobs.
- Computes `next_run_at_ms` for each job.
- Uses a single timer to wake at the next due time.
- When due:
  - marks the job “running”
  - executes job action with a timeout
  - records status, duration, next run time
  - applies backoff on repeated errors
  - for “main/systemEvent” jobs: enqueues a system event then requests heartbeat wake

**(B) System event queue**
- Per session, append-only but bounded (OpenClaw keeps ~20).
- Each event has a `contextKey` (used for dedupe / replacement) and a `kind` (cron/exec/manual/heartbeat-noise).
- Heartbeat claims and drains events atomically, so events are not lost and not processed twice.

**(C) Heartbeat wake + runner**
- Wake requests are coalesced (OpenClaw’s `HeartbeatWake`).
- Runner checks “requests in flight” (session busy) and skips/retries.
- Runner reads `HEARTBEAT.md` to decide whether to run at all (skip if file is “effectively empty”, unless bypassed by cron/exec/system events).
- Runner decides which prompt to run:
  - Cron/system events prompt (relay reminders) vs default heartbeat prompt.
- Runner runs an internal agent turn and interprets output:
  - `HEARTBEAT_OK` / `NO_REPLY` => suppress delivery
  - otherwise deliver to configured target(s)

### 1.2 Isolated cron runs (MVP requirement)
OpenClaw’s isolated cron jobs create **a new session per run** and keep a pointer to the latest run session; old run sessions are reaped after retention while the latest remains. We replicate that behavior with:
- new CP session per cron run
- cron job state tracks `last_run_session_id`
- reaper deletes older run sessions excluding the latest per job

---

## 2) High-level architecture in Control‑Plane

### 2.1 New components (Control‑Plane package)

Add under `packages/control-plane/src/scheduler/` (or `src/cron/` and `src/heartbeat/` if you prefer split):

- `CronService`
  - owns cron job timer loop
  - CRUD + validation for jobs
  - runs due jobs; emits CronEvents; handles backoff/stuck-running cleanup
  - integrates with SystemEvents + HeartbeatService
- `HeartbeatService`
  - owns heartbeat wake + interval scheduling per project/session
  - runs heartbeat turns via RunManager
  - consumes SystemEvents (claim/drain)
  - delivers outbound heartbeat messages via GatewayServer
- `HeartbeatWake`
  - coalesces wake requests per (projectId, sessionId)
- `SystemEventsService` (thin)
  - repository wrapper + dedupe/limits + claim/drain semantics
- Reaper logic
  - cron-run session retention cleanup (bounded + throttled)

### 2.2 New repositories (SQLite-backed)

Add under `packages/control-plane/src/db/repositories/`:

- `CronJobsRepositoryDb`
- `HeartbeatConfigRepositoryDb`
- `SystemEventsRepositoryDb`

### 2.3 Cross-cutting changes

- **EventHub**: attach per-run metadata to every delivered event envelope so gateways can suppress internal runs even if they miss earlier lifecycle events.
- **RunManager**:
  - add “wait for completion” helper for internal synchronous use (wakeMode=now)
  - add queue depth getter (for “requests-in-flight” checks)
  - exclude internal runs from snapshots by default (optional include for admin tooling)
- **Gateways** (discord, terminal, slack, admin-ui, etc.): ignore events where `envelope.run.visibility === 'internal'` and do not render/announce those runs.

---

## 3) Data model & persistence

### 3.1 Cron jobs

#### Shared types (`@lherron/shared`)
Add:

```ts
export type CronWakeMode = 'now' | 'next-heartbeat';
export type CronSessionTarget = 'main' | 'isolated';

export type CronSchedule =
  | { kind: 'every'; every: string; anchorMs?: number }                       // "15m", "2h"
  | { kind: 'cron'; expr: string; timezone?: string; staggerMs?: number }     // cron-parser compatible
  | { kind: 'at'; at: string };                                               // ISO date/time or ms-as-string

export type CronPayload =
  | { kind: 'systemEvent'; text: string }
  | { kind: 'agentTurn'; message: string; model?: string; harness?: string; timeoutSeconds?: number };

export type CronDelivery =
  | { mode: 'none' }
  | { mode: 'announce'; target: DeliveryTarget; bestEffort?: boolean }
  | { mode: 'webhook'; to: string; token?: string; bestEffort?: boolean };

export type DeliveryTarget =
  | { kind: 'none' }
  | { kind: 'last' }  // derive from most recent user-visible run in target session
  | { kind: 'binding'; bindingId: string }
  | { kind: 'conversation'; gatewayId: GatewayId; conversation: ConversationRef };

export type CronJobState = {
  nextRunAtMs?: number;
  runningAtMs?: number;
  lastRunAtMs?: number;
  lastDurationMs?: number;
  lastStatus?: 'ok' | 'error' | 'skipped';
  lastError?: string;
  lastSummary?: string;

  // schedule compute errors
  scheduleErrorCount?: number;
  scheduleError?: string;

  // execution errors
  consecutiveErrors?: number;

  // isolated runs bookkeeping
  lastRunSessionId?: SessionId;
  lastRunId?: RunId;
};

export type CronJob = {
  jobId: string;
  projectId: ProjectId;
  name: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;

  sessionTarget: CronSessionTarget;
  // for main jobs: optional explicit sessionId; else resolve “default/main session”
  sessionId?: SessionId;

  wakeMode: CronWakeMode;            // only meaningful for sessionTarget='main'
  deleteAfterRun?: boolean;          // relevant for schedule.kind='at' primarily

  schedule: CronSchedule;
  payload: CronPayload;
  delivery?: CronDelivery;           // webhook allowed for both; announce only for isolated

  state: CronJobState;
};
```

#### SQLite table `cron_jobs`

Key fields should be queryable without JSON parsing:

- `job_id TEXT PRIMARY KEY`
- `project_id TEXT NOT NULL`
- `name TEXT NOT NULL`
- `enabled INTEGER NOT NULL`
- `session_target TEXT NOT NULL` (`main|isolated`)
- `session_id TEXT NULL`
- `wake_mode TEXT NOT NULL`
- `delete_after_run INTEGER NOT NULL DEFAULT 0`
- `schedule_json TEXT NOT NULL`
- `payload_json TEXT NOT NULL`
- `delivery_json TEXT NULL`
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`

State columns (indexable):
- `next_run_at_ms INTEGER NULL`
- `running_at_ms INTEGER NULL`
- `last_run_at_ms INTEGER NULL`
- `last_status TEXT NULL`
- `consecutive_errors INTEGER NULL`
- `schedule_error_count INTEGER NULL`
- `schedule_error TEXT NULL`
- `last_duration_ms INTEGER NULL`
- `last_error TEXT NULL`
- `last_summary TEXT NULL`
- `last_run_session_id TEXT NULL`
- `last_run_id TEXT NULL`

Indexes:
- `(enabled, next_run_at_ms)`
- `(project_id, enabled, next_run_at_ms)`
- `(running_at_ms)` (optional)

### 3.2 System events

#### Shared types
```ts
export type SystemEventKind = 'cron' | 'exec' | 'manual' | 'heartbeat-noise';

export type SystemEvent = {
  id: string;
  projectId: ProjectId;
  sessionId: SessionId;
  kind: SystemEventKind;
  contextKey?: string;
  text: string;
  createdAt: number;

  // claim/drain
  claimedBy?: string;     // runId or claim UUID
  claimedAt?: number;
};
```

#### SQLite table `system_events`
- `id TEXT PRIMARY KEY`
- `project_id TEXT NOT NULL`
- `session_id TEXT NOT NULL`
- `kind TEXT NOT NULL`
- `context_key TEXT NULL`
- `text TEXT NOT NULL`
- `created_at INTEGER NOT NULL`
- `claimed_by TEXT NULL`
- `claimed_at INTEGER NULL`

Indexes:
- `(project_id, session_id, created_at)`
- `(project_id, session_id, claimed_by, created_at)`
- `(context_key)` optional

Semantics:
- Maintain **max N events** per (projectId, sessionId), default N=20. Enforced on insert (delete oldest beyond N).
- Dedupe rule (OpenClaw-like):
  - if new event’s `text` equals last event `text` for same session, skip insert
  - if `contextKey` matches an existing unclaimed event, replace that event’s text instead of inserting a new row (helps avoid repeated reminders)

### 3.3 Heartbeat configuration

#### Shared types
```ts
export type HeartbeatActiveHours = {
  timezone: string; // IANA tz
  start: string;    // "HH:MM"
  end: string;      // "HH:MM" (can cross midnight)
};

export type HeartbeatConfig = {
  projectId: ProjectId;
  enabled: boolean;

  // which session the heartbeat runs against (defaults to “default session”)
  sessionId?: SessionId;

  every?: string;                 // default "30m"
  prompt?: string;                // default OpenClaw prompt
  ackMaxChars?: number;           // default 300
  activeHours?: HeartbeatActiveHours;

  // delivery
  target?: DeliveryTarget;        // default {kind:'last'}
  // model/harness overrides per heartbeat run
  model?: string;
  harness?: string;
};
```

#### SQLite table `heartbeat_config`
- `project_id TEXT PRIMARY KEY`
- `enabled INTEGER NOT NULL`
- `session_id TEXT NULL`
- `every TEXT NULL`
- `prompt TEXT NULL`
- `ack_max_chars INTEGER NULL`
- `active_hours_json TEXT NULL`
- `target_json TEXT NULL`
- `model TEXT NULL`
- `harness TEXT NULL`
- `updated_at INTEGER NOT NULL`

---

## 4) Scheduling semantics

### 4.1 Cron schedule computation (OpenClaw-equivalent)

Implement pure utilities (ported/translated from OpenClaw):

- `parseDurationMs(raw, { defaultUnit })`
- `parseAbsoluteTimeMs(raw)`:
  - accept numeric ms strings
  - accept ISO date, ISO datetime; if no timezone suffix, assume UTC like OpenClaw
- Cron parsing: use `cron-parser` with tz option

Cron schedule computation function:

`computeJobNextRunAtMs(job, nowMs) -> number|undefined`

Rules:
- if `!job.enabled`: undefined
- schedule.kind = `every`:
  - `everyMs = parseDurationMs(schedule.every, defaultUnit='m')`
  - anchorMs = schedule.anchorMs ?? job.createdAt
  - next = smallest time > now aligned to anchor modulo everyMs
- schedule.kind = `at`:
  - one-shot stays due until **success**? OpenClaw computes due until ok, but then disables after first run regardless of outcome. We replicate OpenClaw behavior precisely:
    - compute `atMs`
    - return `atMs` if job.enabled and not yet run successfully
- schedule.kind = `cron`:
  - compute `staggerMs`:
    - if schedule.staggerMs present use it (normalized)
    - else if expr is “top of hour” or similar (OpenClaw’s heuristics), default stagger 5m
    - else 0
  - stable per-job offset:
    - `offsetMs = sha256(jobId).u32 % staggerMs`
  - compute baseNext from cron parser with cursor shifted backward by offset (OpenClaw’s `computeStaggeredCronNextRunAtMs`)
  - return baseNext + offsetMs
  - retry once with `nowMs` rounded up to next second if parser returns undefined due to boundary

Schedule error handling:
- On cron parse errors or invalid duration:
  - increment `schedule_error_count`
  - store `schedule_error` text
  - if `schedule_error_count >= 3`, auto-disable job (`enabled=false`) to stop tight loops

### 4.2 Cron execution state machine

Per job execution, the scheduler does:

1) **Acquire run lease** (atomic update):
- Select due jobs: `enabled=1 AND next_run_at_ms <= now AND (running_at_ms IS NULL)`
- For each due job, attempt:
  - `UPDATE cron_jobs SET running_at_ms = now WHERE job_id=? AND running_at_ms IS NULL`
  - if changes=0 => someone else took it

2) **Execute with timeout**
- `DEFAULT_JOB_TIMEOUT_MS = 10m` (OpenClaw’s default)
- if payload.kind=systemEvent & sessionTarget=main:
  - enqueue system event + wake heartbeat
- if payload.kind=agentTurn & sessionTarget=isolated:
  - run isolated session + deliver

3) **Finalize**
- clear `running_at_ms`
- set `last_run_at_ms`, `last_duration_ms`, `last_status`, etc
- compute and set `next_run_at_ms` via schedule rules (unless at+disabled or job deleted)
- backoff on consecutive execution errors:
  - `consecutive_errors = (prev||0)+1`
  - delay next run by min(2^n * 5s, 5m) (OpenClaw’s rough shape; keep parameters configurable)
- if success: `consecutive_errors=0`

Stuck run cleanup:
- On CronService start and periodically:
  - if `running_at_ms < now - STUCK_RUN_MS` (OpenClaw uses 2h), clear running and mark last_status=error with last_error="stuck run cleared"

Delete-after-run:
- If `deleteAfterRun=true` and schedule.kind='at' and last_status='ok':
  - delete job row

### 4.3 Heartbeat interval + wake scheduling

Heartbeat is not a cron expression; it’s a periodic interval with active hours gating.

Per (projectId, sessionIdResolved):
- intervalMs = parseDurationMs(cfg.every ?? "30m", defaultUnit='m')
- schedule next interval tick relative to “last run attempt” (not wall-clock aligned unless you want alignment)

Wake requests:
- `requestHeartbeatNow({projectId, sessionId, reason})`
  - store reason in a set (coalesce)
  - schedule a soon tick (0–250ms jitter) but if one already scheduled sooner, keep sooner

Busy retry:
- if heartbeat run is skipped due to session busy (“requests-in-flight”), retry after:
  - `busyRetryDelayMs = 2s` default
  - with max wait for “wakeMode=now” caller: `busyMaxWaitMs = 30s` default

---

## 5) Heartbeat runner behavior

### 5.1 Preflight gating (OpenClaw-equivalent)

Inputs: (projectId, sessionId, reasons[])

Steps:

1) **Active hours gating**
- If `cfg.activeHours` defined and current time is outside window:
  - if there are pending system events of kind `cron` (or reason includes `cron:`) => bypass and run anyway
  - else skip with reason `outside-active-hours` and schedule next tick at the next window start

2) **Session busy check**
- Determine if session has requests in flight:
  - active run exists OR queueDepth > 0
- If busy:
  - return `{status:'skipped', reason:'requests-in-flight'}` without consuming events

3) **Heartbeat file gating**
- Read `HEARTBEAT.md` in the project workspace (or session workspace if per-session workspaces are used):
  - If file exists and is “effectively empty” per OpenClaw rules (ignore headers, empty checkboxes, whitespace):
    - bypass if pending cron events or reason indicates cron/exec/wake
    - otherwise skip with `empty-heartbeat-file`
  - If file missing, do **not** auto-skip (OpenClaw behavior): the prompt will tell the agent to read it “if it exists”.

4) **System events presence**
- Peek pending system events:
  - if any exist, bypass empty-heartbeat-file skip and run (because this is how cron reminders get delivered even if `HEARTBEAT.md` is empty)

### 5.2 Claim/drain system events

When the runner decides it will run:
- `claimId = runId` (or new UUID)
- `events = systemEvents.claim(projectId, sessionId, claimId, limit=20)`
- If run succeeds and we proceed past completion handling:
  - `systemEvents.drainClaim(claimId)` (delete rows)
- If run fails or is cancelled:
  - `systemEvents.releaseClaim(claimId)` so they can be retried

This makes system event consumption robust across process restarts and avoids losing events.

### 5.3 Prompt selection

If claimed events include any of:
- kind == `cron` (or generic “non-noise” events)
then use a **cron reminder prompt**:

> “A scheduled reminder has been triggered. The reminder content is: … Please relay this reminder to the user…”

Otherwise use the configured heartbeat prompt (`cfg.prompt`) or default OpenClaw prompt:

> “Read HEARTBEAT.md if it exists… If nothing needs attention, reply HEARTBEAT_OK.”

(Optionally also include current timestamp line like OpenClaw does.)

### 5.4 Run execution

Heartbeat runs are **internal runs** executed via RunManager:

NormalizedInput for heartbeat:
- `gatewayId = 'internal'`
- `projectId`
- `conversation` omitted
- `ui` omitted
- `metadata` includes:
  - `mode: 'detached'` (so RunStarter doesn’t require a connected gateway)
  - `visibility: 'internal'`
  - `kind: 'heartbeat'`
  - `sessionId: <target sessionId>`
  - `heartbeatReason: <joined reasons>`
  - optional: `model`, `harness` overrides from config

RunManager enqueue ensures heartbeat turns serialize with user runs in that session (because they share the same session queue), which matches OpenClaw’s “don’t run when requests-in-flight”.

### 5.5 Output classification and delivery

Adopt OpenClaw token semantics:
- `HEARTBEAT_OK` means “no message”
- `NO_REPLY` means “suppress delivery”

Implement `stripHeartbeatToken(text, {maxAckChars})` and `isSilentReplyText` equivalents (ported from OpenClaw):
- if output empty or only `HEARTBEAT_OK` (optionally with lightweight markup), do not deliver
- if output starts with `HEARTBEAT_OK` but has substantive text beyond `ackMaxChars`, strip token and deliver the remainder
- if output is `NO_REPLY` (prefix/suffix), do not deliver

Delivery target resolution:
- `cfg.target` default `{kind:'last'}`
- resolve `{kind:'last'}` by querying the most recent **user-visible** run for that session (or project) with a valid `input.conversation` and gatewayId
- resolve `{kind:'binding'}` by reading binding record and using `binding.gatewayId + binding.conversation`

Announce delivery uses `gatewayServer.sendMessage(gatewayId, {channelId, threadId, content})`.

If delivery target cannot be resolved:
- if `bestEffort=true`, log + suppress
- else surface as heartbeat error (logged; optionally emit admin event)

---

## 6) Cron job execution behavior

### 6.1 Valid job shapes (match OpenClaw constraints)

Enforce:
- `sessionTarget='main'` => `payload.kind='systemEvent'`
- `sessionTarget='isolated'` => `payload.kind='agentTurn'`
- `delivery.mode='announce'` only allowed for `sessionTarget='isolated'`
- `delivery.mode='webhook'` allowed for both targets

### 6.2 Main/systemEvent job execution

On due:
1) Normalize system text:
- `text = payload.text.trim()`
- if empty => status `skipped` (and still compute next run)

2) Enqueue system event:
- `systemEvents.enqueue(sessionIdResolved, { kind:'cron', contextKey: jobId, text })`

3) Wake heartbeat:
- if `wakeMode='next-heartbeat'`: `heartbeat.requestHeartbeatNow({reason:`cron:${jobId}`})`
- if `wakeMode='now'`:
  - attempt `heartbeat.runOnce({reason:`cron:${jobId}`})`
  - if skipped busy: retry until `busyMaxWaitMs` then fallback to requestHeartbeatNow

4) Optional webhook:
- if delivery.mode='webhook': POST CronEvent payload (below)

CronEvent payload (webhook POST body):
```json
{
  "type": "cron",
  "jobId": "...",
  "projectId": "...",
  "action": "finished",
  "status": "ok|error|skipped",
  "runAtMs": 123,
  "durationMs": 456,
  "summary": "system event text",
  "nextRunAtMs": 123,
  "sessionId": "..."
}
```

Webhook auth:
- if `delivery.token` set: send `Authorization: Bearer <token>`
- also support global env `CP_CRON_WEBHOOK_TOKEN` if you want a single token

SSRF guard:
- require `http://` or `https://`
- optionally allowlist hostnames via `CP_WEBHOOK_HOST_ALLOWLIST` (comma-separated)
- reject private IP ranges unless explicitly allowed

### 6.3 Isolated/agentTurn job execution

On due:

1) Create new session (fresh per run)
- `sessionId = uuid()`
- `session.source = { kind:'batch', interactive:false, batchKind:'cron_run', jobId, runAtMs }` (extend SessionSource accordingly)
- `session.name = "Cron: <job.name>"` (optionally include date)
- backendKind/config:
  - default from project config
  - optional job payload overrides (model/harness) applied via run metadata overrides rather than mutating session

2) Start internal run in that session
- NormalizedInput metadata:
  - `mode:'detached'`
  - `visibility:'internal'`
  - `kind:'cron.isolated'`
  - `sessionId:<new>`
  - `cronJobId:<jobId>`
  - optional `model`, `harness`
- prompt: `payload.message`

3) Await completion (bounded by job timeout)
- prefer `runManager.waitForCompletion(runId, timeoutMs)` (new helper)
- on timeout:
  - attempt `sessionBackend.interruptInFlight(projectId,{sessionId, runId, reason:'cron timeout'})` if available
  - mark job error with last_error="timeout"
  - do not delete system events (none involved)

4) Capture output for delivery
- primary: `run.finalOutput`
- fallback: last `message_assistant_final` observed in events stream (RunManager already tracks drafts/final output)

5) Delivery
- if delivery.mode='announce':
  - resolve DeliveryTarget (binding/last/conversation)
  - send message content = output after applying:
    - silent token suppression (`NO_REPLY`)
    - optionally strip `HEARTBEAT_OK` token if it appears
- if delivery.mode='webhook':
  - POST payload including output + runId + sessionId
- if delivery.mode='none': do nothing

6) Update job state
- `state.lastRunSessionId = sessionId`
- `state.lastRunId = runId`

7) Session retention
- Do **not** delete latest run session (keep for debugging).
- Reaper deletes older cron_run sessions older than retention (default 24h) excluding `lastRunSessionId` of every job.

---

## 7) Internal-run visibility and gateway suppression (critical)

Without this, chat gateways will render “external runs” for heartbeats/cron, which is unacceptable.

### 7.1 Define “internal run” at the source

A run is internal if:
- `run.input.metadata.visibility === 'internal'` (string because metadata map)
or run.kind is in a known internal set: `heartbeat`, `cron.isolated`, `cron.maintenance`.

Canonical approach: **always set `visibility='internal'`** for heartbeat + cron isolated runs.

### 7.2 Attach run metadata to every event envelope

Update shared WS payload:

`ControlPlaneSessionEvent` (in `@lherron/shared/events.ts`) add:

```ts
export interface ControlPlaneSessionEvent {
  projectId: ProjectId;
  runId?: RunId;
  streamId: string;
  seq: number;
  event: RexSessionEvent;
  run?: { kind?: string; visibility?: 'user' | 'internal' };
}
```

Update EventHub:
- accept a `getRunMeta(runId)` callback (from RunManager + runHistory fallback)
- on emit, if runId present:
  - `runMeta = getRunMeta(runId)` and attach to envelope
  - if unavailable, omit

Update shared zod schema accordingly (`packages/shared/src/schemas/session-events.ts`).

### 7.3 Gateway behavior

Every gateway’s session event manager must:
- if `envelope.run?.visibility === 'internal'`: ignore the event (no state update, no render)
- optionally keep a set of internal runIds to drop subsequent events even if later envelopes omit metadata (shouldn’t happen, but defensive)

Also update snapshot rendering paths:
- snapshots should exclude internal runs by default, OR include them but mark and ensure gateways ignore them. Prefer excluding to reduce noise.

### 7.4 RunManager snapshot filtering

Update `RunManager.getRunSummaries(projectId)` to:
- exclude internal runs by default:
  - `if (run.input.metadata?.visibility === 'internal') continue`
- add optional parameter `{ includeInternal?: boolean }` for admin tooling.

This prevents internal runs from showing up in `wantSnapshot` results and from consuming the session cap.

---

## 8) Public/admin APIs

Add under `packages/control-plane/src/admin-router/`:

### 8.1 Cron APIs
- `GET /admin/projects/:projectId/cron/jobs`
- `POST /admin/projects/:projectId/cron/jobs`
- `PATCH /admin/projects/:projectId/cron/jobs/:jobId`
- `DELETE /admin/projects/:projectId/cron/jobs/:jobId`
- `POST /admin/projects/:projectId/cron/jobs/:jobId/run` (force run once; runs regardless of schedule; respects job timeout; for main jobs, enqueues event + wakes heartbeat)

Request/response payloads should be typed with shared `CronJob` types.

Validation rules on create/update:
- enforce supported job shapes (section 6.1)
- validate schedule parseability (but still store raw; on parse errors set schedule_error and disable after repeated)

### 8.2 Heartbeat config APIs
- `GET /admin/projects/:projectId/heartbeat`
- `PUT /admin/projects/:projectId/heartbeat` (upsert config)
- `POST /admin/projects/:projectId/heartbeat/wake` (requestHeartbeatNow)
- `POST /admin/projects/:projectId/heartbeat/runOnce` (force run; returns run result and delivery decision)

### 8.3 System events APIs (optional but very useful for debugging)
- `GET /admin/projects/:projectId/sessions/:sessionId/system-events`
- `DELETE /admin/projects/:projectId/sessions/:sessionId/system-events` (drain)

---

## 9) Operational knobs (env/config)

Recommended env vars (defaults match OpenClaw-ish behavior):

- `CP_CRON_ENABLED=true|false` (default false in prod until ready)
- `CP_HEARTBEAT_ENABLED=true|false` (default false in prod until ready)

Cron:
- `CP_CRON_JOB_TIMEOUT_MS=600000`
- `CP_CRON_STUCK_RUN_MS=7200000`
- `CP_CRON_MAX_SCHEDULE_ERRORS=3`
- `CP_CRON_ERROR_BACKOFF_BASE_MS=5000`
- `CP_CRON_ERROR_BACKOFF_MAX_MS=300000`
- `CP_CRON_SESSION_RETENTION=24h` or `false`
- `CP_CRON_REAPER_MIN_INTERVAL_MS=300000`

Heartbeat:
- `CP_HEARTBEAT_DEFAULT_EVERY=30m`
- `CP_HEARTBEAT_ACK_MAX_CHARS=300`
- `CP_HEARTBEAT_BUSY_RETRY_DELAY_MS=2000`
- `CP_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS=30000`

Webhook safety:
- `CP_WEBHOOK_HOST_ALLOWLIST=...`
- `CP_WEBHOOK_ALLOW_PRIVATE_IP=false`

---

## 10) Implementation notes (where it hooks into existing CP)

### 10.1 Startup wiring (`packages/control-plane/src/index.ts`)
Instantiate and start:
- `systemEventsRepo`, `cronJobsRepo`, `heartbeatRepo`
- `systemEventsService`, `heartbeatService`, `cronService`

Wire dependencies:
- CronService needs:
  - repos
  - HeartbeatService (request/runOnce)
  - RunManager (for isolated runs)
  - SessionRepo (create sessions)
  - GatewayServer (announce delivery)
- HeartbeatService needs:
  - HeartbeatConfigRepo
  - SystemEventsRepo
  - RunManager
  - SessionRepo (resolve default session)
  - GatewayServer
  - filesystem access to workspace root(s)

### 10.2 Default session resolution for project heartbeats/main cron
Use SessionRepository’s existing “default session” behavior (it already creates a `Default` session per project for channel conversations). Add a helper:
- `getOrCreateDefaultSession(projectId): SessionId`
  - use `sessionRepo.listSessions(projectId)` to find name == "Default" and status active
  - else create with backendKind from project config and source `{kind:'batch', batchKind:'system'}`

This avoids tying heartbeat to a specific binding.

---

## 11) Phased test plan (full implementation ships; validation in spikes)

The intent here is: implement everything above in one integrated PR set, but de-risk by validating in focused spikes with progressively higher fidelity.

### Spike 1: Pure-function correctness (no DB, no run backend)
- Unit tests for:
  - `parseDurationMs`, `parseAbsoluteTimeMs`
  - cron `computeStaggeredCronNextRunAtMs` (stable hash offset + boundary retry)
  - `isHeartbeatContentEffectivelyEmpty` (exact OpenClaw behavior)
  - `stripHeartbeatToken` + `isSilentReplyText`
  - active hours gating (`isWithinActiveHours`) including cross-midnight and timezone handling

Pass criteria: deterministic outputs match known fixtures.

### Spike 2: Repository + persistence semantics (SQLite only)
- Tests for `CronJobsRepositoryDb`:
  - due-job leasing (`running_at_ms` compare-and-set)
  - schedule error counters + auto-disable
  - stuck-run clearing queries
- Tests for `SystemEventsRepositoryDb`:
  - dedupe by lastText
  - replace by contextKey
  - max queue length enforcement
  - claim/drain/release behavior with concurrent claim attempts
- Tests for `HeartbeatConfigRepositoryDb`:
  - upsert + defaults

Pass criteria: transactional semantics prevent double-claims and preserve events on failure.

### Spike 3: CronService timer loop (MockSessionBackend)
- Use `MockSessionBackend` to make runs complete immediately.
- Validate:
  - `every` schedule and `cron` schedule cause runs at expected times
  - `at` schedule runs once and disables/deletes correctly
  - backoff behavior on injected errors
  - webhook delivery payload shape & retry handling (mock fetch)
  - “main job” enqueues system events and requests heartbeat wake

Pass criteria: job state transitions in DB match expectations.

### Spike 4: HeartbeatService runner logic (MockSessionBackend)
- Validate:
  - skip on empty `HEARTBEAT.md` unless cron events pending
  - skip outside active hours unless cron events pending
  - busy skip and retry scheduling (simulate active run)
  - system event claim/drain across success/failure
  - output suppression with `HEARTBEAT_OK` and `NO_REPLY`

Pass criteria: no deliveries when suppressed; events drained only on success.

### Spike 5: End-to-end gateway suppression (Discord gateway in test harness)
- Start CP + discord gateway (or a lightweight gateway stub).
- Trigger:
  - heartbeat run
  - cron isolated run
- Validate:
  - internal runs do **not** generate “external run” messages
  - only deliberate announce deliveries appear
- Validate reconnect flow:
  - gateway reconnect + snapshot: internal runs are not rendered

Pass criteria: no UI noise from background runs.

### Spike 6: ASP backend integration smoke tests (real harness, small prompts)
- Enable heartbeat every short interval in a test project.
- Verify:
  - no runaway loops
  - job timeouts interrupt correctly (if supported)
  - cron reminders deliver reliably
  - retention reaper removes old cron sessions without touching latest

Pass criteria: stable for multiple hours with modest schedules.

### Spike 7: Failure injection + recovery
- Kill CP during:
  - cron job running
  - heartbeat with claimed events
- Restart and validate:
  - stuck `running_at_ms` cleared after threshold
  - claimed events released after claim TTL (optional) or on explicit cleanup
  - no event loss; reminders eventually delivered once

Pass criteria: eventual delivery and no double-processing.

---

## 12) Edge cases and failure modes (explicit)

- **Gateway disconnected**: announce delivery fails; if bestEffort, suppress; else job/heartbeat records error.
- **Multiple CP instances**: without DB leasing semantics, jobs can double-run. This spec’s compare-and-set `running_at_ms` lease is required; for full safety add `lease_owner` + `lease_expires_at` and renewals.
- **Busy session**: heartbeat skips; cron main jobs still enqueue events; events remain until heartbeat can run.
- **Run cancellation**: current `RunManager.cancelRun` does not interrupt backend execution; to make job timeouts meaningful, implement calling `sessionBackend.interruptInFlight` when cancelling an active run (or add a dedicated internal cancel path).
- **Internal run transcript pollution**: internal runs will still exist in run history (by design). The hard requirement is that they do not leak to user-facing gateways; that’s handled via envelope metadata + gateway filters + snapshot filtering.

---

If you want this as an actual repo-local `specs/NNN-cron-heartbeat.md` document with code-adjacent TODO checkboxes and API payload examples for each endpoint, I can format it that way too, but the technical content above is already structured to hand directly to the implementation team.

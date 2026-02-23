# Cron + Heartbeat E2E Runbook (Control-Plane Project)

This runbook validates cron scheduling, heartbeat execution, delivery behavior, and internal-run suppression using the `control-plane` project as the test subject.

## Scope

- Project under test: `control-plane`
- Stack: `dev` (`http://127.0.0.1:18420`, token `dev`)
- APIs under test:
  - `/admin/projects/:projectId/cron/*`
  - `/admin/projects/:projectId/heartbeat*`
  - `/admin/projects/:projectId/sessions/:sessionId/system-events`

## Prerequisites

1. Build the workspace:

```bash
bun run build
```

2. Start control-plane (and optional admin UI):

```bash
just start-cp
just start-admin
```

3. Ensure the `control-plane` project is registered:

```bash
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.projects[].projectId'
```

If `control-plane` is missing:

```bash
just add-project /Users/lherron/praesidium/control-plane control-plane
```

4. Optional: run a webhook receiver for delivery verification:

```bash
node -e "import http from 'node:http';http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{console.log(req.method,req.url);console.log(b);res.writeHead(200);res.end('ok');});}).listen(8787,'127.0.0.1',()=>console.log('webhook listening on 127.0.0.1:8787'));"
```

## Test 1: Heartbeat Config + Manual Run

1. Create/overwrite heartbeat config for `control-plane`:

```bash
curl -s -X PUT 'http://127.0.0.1:18420/admin/projects/control-plane/heartbeat' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "enabled": true,
    "every": "30m",
    "target": {"kind":"none"}
  }' | jq .
```

2. Trigger one manual heartbeat run:

```bash
curl -s -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/heartbeat/runOnce' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{"reasons":["manual:e2e"]}' | jq .
```

Expected:
- `result.status` is `ok` or `skipped` (depending on HEARTBEAT.md gating and busy state).
- No user-facing gateway noise (internal run visibility is suppressed).

## Test 2: Main Cron Job -> System Event + Heartbeat Wake

1. Create a main/systemEvent cron job:

```bash
MAIN_JOB_ID=$(curl -s -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "name": "e2e-main-cron",
    "sessionTarget": "main",
    "wakeMode": "now",
    "schedule": {"kind":"every","every":"10m"},
    "payload": {"kind":"systemEvent","text":"E2E main cron reminder"}
  }' | jq -r '.job.jobId')
echo "$MAIN_JOB_ID"
```

2. Force-run the job:

```bash
curl -s -X POST "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${MAIN_JOB_ID}/run" \
  -H 'x-cp-token: dev' | jq .
```

3. Fetch updated job state:

```bash
curl -s "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${MAIN_JOB_ID}" \
  -H 'x-cp-token: dev' | jq .
```

Expected:
- `lastStatus` is `ok` (unless heartbeat/delivery hard-failure is configured).
- `lastSummary` includes cron text.

## Test 3: Isolated Cron Job -> Webhook Delivery + Internal Visibility

1. Create isolated/agentTurn cron job with webhook delivery:

```bash
ISO_JOB_ID=$(curl -s -X POST 'http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "name": "e2e-isolated-cron",
    "sessionTarget": "isolated",
    "schedule": {"kind":"every","every":"15m"},
    "payload": {"kind":"agentTurn","message":"Respond with a short e2e webhook payload."},
    "delivery": {"mode":"webhook","to":"http://127.0.0.1:8787/cron","bestEffort":false}
  }' | jq -r '.job.jobId')
echo "$ISO_JOB_ID"
```

2. Force-run it:

```bash
curl -s -X POST "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${ISO_JOB_ID}/run" \
  -H 'x-cp-token: dev' | jq .
```

3. Inspect job state:

```bash
curl -s "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${ISO_JOB_ID}" \
  -H 'x-cp-token: dev' | jq .
```

Expected:
- `lastRunSessionId` is populated.
- `lastRunId` is populated.
- Webhook receiver logs a JSON payload with `type=cron`, `jobId`, `status`, `runId`, `sessionId`.
- Internal run events are not rendered by user-facing viewers/gateways.

## Test 4: System Event Debug Endpoints

1. List pending events for a session:

```bash
SESSION_ID="<session-id>"
curl -s "http://127.0.0.1:18420/admin/projects/control-plane/sessions/${SESSION_ID}/system-events" \
  -H 'x-cp-token: dev' | jq .
```

2. Clear session events:

```bash
curl -s -X DELETE "http://127.0.0.1:18420/admin/projects/control-plane/sessions/${SESSION_ID}/system-events" \
  -H 'x-cp-token: dev' | jq .
```

Expected:
- `GET` returns queued events.
- `DELETE` returns `{ "cleared": <n> }`.

## Test 5: Internal Suppression Sanity Check (Viewer)

Run text viewer:

```bash
bun run --filter @lherron/text-viewer start -- --project control-plane --token dev --ws ws://127.0.0.1:18420/ws
```

Then trigger heartbeat/cron jobs from this runbook.

Expected:
- Viewer does not show heartbeat/cron internal runs as user-visible run cards.
- Deliberate user-visible deliveries (for example webhook side effects or explicit announce targets) still occur.

## Cleanup

Delete test jobs:

```bash
curl -s -X DELETE "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${MAIN_JOB_ID}" -H 'x-cp-token: dev'
curl -s -X DELETE "http://127.0.0.1:18420/admin/projects/control-plane/cron/jobs/${ISO_JOB_ID}" -H 'x-cp-token: dev'
```

Disable heartbeat config:

```bash
curl -s -X PUT 'http://127.0.0.1:18420/admin/projects/control-plane/heartbeat' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{"enabled":false}' | jq .
```

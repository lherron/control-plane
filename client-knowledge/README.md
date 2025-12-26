# Rex Debugging (Swift Gateway + pi backend)

This folder is the compact debugging reference for the Swift gateway that talks
**directly to Control Plane (CP) via WebSocket + REST** and uses the **pi backend**.

Start here:
- **logs-and-state.md** -- every log, log dir, state dir, and log-related env var.
- **data-structures.md** -- canonical definitions (project/session/run/backend/etc.).
- **lifecycle.md** -- session/run/event lifecycle and where each event comes from.
- **debugging.md** -- practical triage steps + commands.

Quick triage checklist (fast path):
1) Confirm CP is reachable: `GET /admin/status` (auth header `x-rex-token`).
2) Confirm WS handshake + subscribe: look for `cp.ws.conn.*` and `event-hub.subscribe` in CP logs.
3) Find runId + status: `GET /admin/runs?projectId=...`.
4) If event flow is unclear: `GET /debug/ledger?tail=200` or `rex tail-ledger`.
5) For pi history: inspect pi JSONL session files (see `logs-and-state.md`).

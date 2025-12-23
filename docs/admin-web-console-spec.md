# Admin Web Console (Control Plane)

## Summary
A web-based admin console for the control plane that lets operators manage projects and
bindings, inspect sessions/runs, and monitor overall system health. This document defines
features, UI structure, API surface, and a phased delivery plan.

## Goals
- Provide a single place to add/update/remove projects and bindings.
- Give a live dashboard of project/session health, activity, and runs.
- Make core control-plane actions discoverable and safe (confirmation, audit).
- Be deployable alongside the control plane with minimal configuration.

## Non-Goals (for MVP)
- Replacing gateway-native UIs (Discord, terminal). This is an admin surface.
- Deep code editing or repository manipulation.
- Fine-grained RBAC beyond a shared admin token.

## Primary Users
- Operators and maintainers of Rex control-plane deployments.
- Power users who manage multiple projects and sessions daily.

## Core Entities (current types)
- ProjectConfig: projectId, rootDir, createdAt, sessionBackend?, permissionPolicy?
- Binding: bindingId, gatewayId, conversation{kind, workspaceId?, channelId?, threadId?, userId?},
  projectId, createdAt (sessionId optional in shared types, not yet in protocol schema)
- SessionRecord: sessionId, projectId, status, createdAt, lastActivityAt, name?, description?,
  backendKind, backend?, gatewayMeta?
- Run: runId, projectId, sessionId?, status, createdAt, ui, progress?, toolHistory?

## Information Architecture
- Dashboard (overview)
- Projects (list + details)
- Sessions (list + filters)
- Bindings (list + create/delete)
- Gateways (connected gateways + send test message)
- System (health, status, logs, token info)

## Key Features

### 1) Dashboard
- Summary tiles: total projects, active sessions, queued/running runs, gateways online.
- Activity feed: most recent runs, last hooks, permissions awaiting action.
- Project health grid: active run, backend health, last activity, warnings.
- Quick actions: add project, add binding, send test message.

### 2) Projects
- List view with filters (backend kind, permission policy, status).
- Project detail view:
  - Metadata: rootDir, createdAt, backend config, permission policy.
  - Active run + last completed run.
  - Sessions table scoped to project.
  - Bindings for this project.
  - Actions: edit project config, remove project, restart backend (future API).

### 3) Sessions
- Global sessions table with filters (project, status, backend kind).
- Session detail drawer:
  - Name/description, status, last activity, backend refs.
  - Runs for this session.
  - Gateway metadata (discord channel/thread if present).
- Actions (future API): rename, archive, restart session backend.

### 4) Bindings
- List view with search by gatewayId, projectId, channel/thread.
- Create binding form (gatewayId + conversation ref + projectId).
- Delete binding with confirmation and impact warning.
- Optional: detect duplicates and show conflicts.

### 5) Gateways & Messaging
- Connected gateways list (id, kind, capabilities, last seen).
- Send test message to a channel/thread (uses /admin/send).

### 6) System / Diagnostics
- Server status: serverTime, uptime (future), stateDir, version hash.
- Health checks (future API): session backend health, permissions system, hook ingress.
- Audit log (future API): project and binding changes, session lifecycle.

## API Surface (current + gaps)

### Existing (control-plane admin router)
- GET /admin/projects
- POST /admin/projects  (create/upsert)
- DELETE /admin/projects/:projectId
- GET /admin/bindings
- POST /admin/bindings
- DELETE /admin/bindings/:bindingId
- GET /admin/sessions
- GET /admin/status
- POST /admin/send

### Needed for full admin UX (proposed)
- PATCH /admin/projects/:projectId  (update sessionBackend, permissionPolicy, rootDir)
- GET /admin/projects/:projectId/status  (backend health, runs, last activity)
- POST /admin/sessions/:sessionId/rename
- POST /admin/sessions/:sessionId/archive
- POST /admin/sessions/:sessionId/restart
- GET /admin/runs?projectId=&sessionId=
- GET /admin/gateways
- GET /admin/audit

## UX & Interaction Notes
- All destructive actions require confirmation and show consequences.
- Form defaults: projectId derived from rootDir (matches registry behavior).
- Inline validation (missing rootDir, invalid ids).
- Surface token/auth errors with remediation guidance.

## Security
- MVP: x-rex-token header in the admin UI (stored in memory, not persisted).
- Future: SSO / OAuth, per-user audit trails, and fine-grained permissions.
- Always warn when the console is exposed beyond localhost.

## Performance & Data Refresh
- Polling cadence: 5-10s for dashboard metrics (configurable).
- Use /admin/status for quick project health snapshots.
- Cache project list and invalidate on write actions.

## Phased Delivery Plan

### Phase 0 (MVP)
- Dashboard summary + project list + binding list + sessions list.
- Project create/delete and binding create/delete.
- Basic admin auth token entry and error handling.

### Phase 1 (Operator Quality-of-Life)
- Project detail view with sessions/runs.
- Gateway list + send test message.
- Inline edit of project config (PATCH endpoint).

### Phase 2 (Ops & Debug)
- Session actions (rename/archive/restart).
- Audit log and health checks.
- Run explorer and permission-request history.

## Open Questions
- Do we want session-aware bindings in the admin UI now, or wait for protocol schema update?
- Where should the admin console be hosted (same process vs separate static bundle)?
- Should the console require HTTPS even in local/dev?

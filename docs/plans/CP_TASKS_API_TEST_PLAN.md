# CP Tasks API Test Plan

## Goals

- Validate the new `/admin/tasks/*` API surface and sync endpoints.
- Ensure compatibility for the legacy `/admin/wrkq/*` routes.
- Verify project scoping against the canonical wrkq SQLite DB.

## Scope

- APIs: `/admin/tasks/*`, `/admin/wrkq/*`, `/admin/projects/wrkq`
- Task lifecycle: list/create/update/comments, cross-project move/copy
- Sync: `/admin/tasks/sync/export` and `/admin/tasks/sync/import`

## Preconditions

- `wrkq` and `wrkqadm` CLIs available in `PATH`
- `tar` available for bundle archive creation
- Canonical DB set with `REX_WRKQ_DB_PATH` (or `WRKQ_DB_PATH`)
- CP token set (`REX_TOKEN`) and passed via `x-rex-token`

## Test Data Setup

- Create canonical DB:
  - `wrkqadm init --db <path>`
- Create project roots:
  - `wrkq mkdir -p <projectId>/inbox --db <path>`
- Register projects with CP:
  - `POST /admin/projects` including `projectId`, `rootDir`, `wrkqEnabled: true`
- Use `x-wrkq-actor` for mutating calls.

## Automated Coverage

- `tests/integration/wrkq-facade.test.js`
  - Regression for `/admin/wrkq/*` (actors, containers, tasks, cross-project move/copy).
  - Uses canonical DB with project-root scoping.
- `tests/integration/tasks-sync.test.js`
  - `/admin/tasks/projects` listing and project scoping.
  - `/admin/tasks/:projectId/containers/tree` and task creation.
  - `/admin/tasks/:projectId/tasks` vs `/admin/tasks/tasks` (cross-project list).
  - `/admin/tasks/sync/export` returns archive with `manifest.json`, `wrkq.db`, and `bundle/`.
  - `/admin/tasks/sync/import` applies bundle and surfaces new tasks.

## Manual Smoke Tests

1. Start CP:
   - `REX_WRKQ_DB_PATH=<db> REX_TOKEN=<token> node packages/control-plane/dist/index.js`
2. Register a project:
   - `POST /admin/projects` with `projectId` and `rootDir`
3. Create and list tasks:
   - `POST /admin/tasks/<projectId>/containers/<containerId>/tasks`
   - `GET /admin/tasks/<projectId>/tasks` (ensure paths are relative)
   - `GET /admin/tasks/tasks` (ensure multiple projects appear)
4. Compatibility check:
   - Repeat the above with `/admin/wrkq/*` and ensure response shapes match.
5. Sync export/import:
   - `POST /admin/tasks/sync/export` with `{ scope: "project" }`
   - On offline DB: `wrkq bundle create --out <dir> --project <projectId>`
   - `POST /admin/tasks/sync/import` with tar archive
   - Confirm imported tasks appear in `/admin/tasks/<projectId>/tasks`

## Regression Checklist

- `/admin/wrkq/containers/tree` returns inbox for each project.
- `/admin/wrkq/:projectId/tasks` lists only project tasks.
- `/admin/wrkq/tasks/:globalTaskId/move` preserves UUID and uses deleted state on source.
- `/admin/projects/wrkq` returns projects with canonical DB path.

## Test Commands

- `npm run build`
- `npm test`

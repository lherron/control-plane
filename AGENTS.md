# Repository Guidelines

## Talking to the user
If you have questions, number them for easier responses.

## Finding your way around
Almost every project has a Justfile.  `just --list` will help a lot when you look at other projects.
Every project should have a 'just install' for installing things.  If your Justfile doesn't have it, add it.

## Stackctl + Local Stack Context
These tools are dogfooded while they're being developed. The goal is **dev running inside `~/projects`** while a **stable stack runs outside** that tree, with shared canonical state where needed.

### What stackctl is
- Repo: `~/projects/stackctl`
- Installed to: `~/.tooling/bin/stackctl` (via `just install` in that repo)
- Purpose: manage **dev** and **stable** stacks side-by-side without breaking the running environment.
- Worktrees: stable lives in `~/.tooling/stacks/stable/<repo>` on branch `stable`, dev lives in `~/projects/<repo>` on branch `main`.

### Stack composition
- `rex` (this repo): control-plane + discord gateway + admin UI.
- `webwrkq`: API + web UI.
- `wrkq`: CLI + DB access (shared canonical DB).
- `agent-spaces`: TS watcher + API + UI.

## Create a task under a different project (overrides WRKQ_PROJECT_ROOT)
wrkq touch --project webwrkq inbox/new-task -t "New Task"


### Ports (fixed, no auto-increment)
- **Stable (84xx):** CP 8420, Admin 8430, Spaces 8421/8422, webwrkq 8451/8450.
- **Dev (184xx):** CP 18420, Admin 18430, Spaces 18421/18422, webwrkq 18451/18450.
- Vite servers run with `--strictPort` to avoid +1 drift.

### Env + state layout
- Templates: `~/.tooling/stacks/env/*.env`
- Generated: `~/.tooling/stacks/env/generated/*.env`
- Each repo's `.env.local` is **symlinked** to the generated file.
- `TOOL_STACK=dev|stable` is injected into base env files (available to all services).
  - If a UI needs it via Vite, ensure `envPrefix` includes `TOOL_`.
- Canonical DB: `~/.control-plane/projects-wrkq.db` (shared).
- CP state/logs: `~/.control-plane/dev/state` + `~/.control-plane/dev/logs` (dev), `~/.control-plane/state` + `~/.control-plane/logs` (stable).

### SQLite storage (new)
- Control Plane now uses SQLite (`control-plane.db`) instead of JSON files.
- **Do NOT symlink the DB file directly** - SQLite uses WAL mode with `.db-wal` and `.db-shm` files.
- Options for shared state between dev/stable:
  - Symlink the entire state directory: `ln -s ~/.control-plane/state ~/.control-plane/dev/state`
  - Use `CP_STATE_DB_PATH` to point both stacks at a shared database
- Legacy `projects.json` symlink is no longer needed (data is in SQLite).

### Logs + tmux
- File logs: `~/.tooling/stacks/logs/<stack>/stack-<stack>-*.log`
  - Each line is prefixed with `[stack:service]`.
- tmux sessions: `stack-<stack>-<service>` (used to run long-lived services).

### Useful stackctl commands
- `stackctl init` (creates worktrees, env, symlinks)
- `stackctl up|down|restart <dev|stable>`
- `stackctl status <dev|stable>` (URLs + health checks + tmux)
- `stackctl logs <dev|stable>` (tail all logs)
- `stackctl doctor` (env/symlink/port/bin checks)
- `stackctl clean <dev|stable>` (stop + lsof ports)
- `stackctl runs <dev|stable> [limit]` (recent CP runs)
- `stackctl cd <dev|stable> <repo>` (prints repo path)
- `stackctl promote` (commit/push dev via `clod` then fast-forward stable from origin/main)

### Diagnosing stackctl issues
- `stackctl status` first: confirms URLs + health + tmux sessions.
- Check `.env.local` is a symlink to `~/.tooling/stacks/env/generated/...`.
- Verify log files exist and are updating under `~/.tooling/stacks/logs/<stack>`.
- Use `stackctl doctor` to confirm required binaries + ports.
- If a service isn’t logging requests, verify the app actually emits access logs (not all do).



## Space Structure & Module Organization

- `packages/*`: TypeScript workspace packages (ESM). Core components include:
  - `packages/control-plane`: HTTP/WS server and core services.
  - `packages/gateway-discord`: Discord gateway adapter.
  - `packages/gateway-core`, `packages/protocol`, `packages/shared`: shared client/protocol/types.
  - `packages/hooks-runtime` + `packages/hooks-bin`: Claude Code hooks runtime and `rex-hook` entrypoint.
- `tests/`: integration + e2e utilities and fixtures (`tests/integration/*.test.js`, `tests/fixtures/*`).
- `docs/` and `*.md` at repo root: design/architecture notes.
- Build outputs land in `dist/` under each package; treat `dist/` as generated.

## Build, Test, and Development Commands

- `bun install`: install dependencies (uses Bun workspaces).
- `bun run build`: TypeScript project build (`tsc --build`), emits `dist/`.
- `bun run dev`: watch TypeScript + start control-plane (see root `package.json`).
- `bun run start:cp`: run the control plane (`@lherron/control-plane`).
- `bun run start:discord`: run the Discord gateway (`@lherron/gateway-discord`).
- `bun run test`: build then run Node’s test runner over `tests/integration/*.test.js`.
- `just up` / `just down` / `just status`: tmux-based local infra helpers (see `Justfile`).

## Coding Style & Naming Conventions

- Formatting/linting: Biome (`bun run lint`, `bun run lint:fix`).
- Defaults: tabs for indentation, single quotes, semicolons, ~100 char lines (see `biome.json`).
- TypeScript: `strict` enabled; prefer small modules and explicit types at boundaries.

## Testing Guidelines

- Framework: Node built-in test runner (`node --test`).
- Put new integration tests in `tests/integration/` and name them `*.test.js`.
- Prefer tests that spin up a real control plane on an ephemeral port (pattern in `tests/integration/cli.test.js`).

## Commit & Pull Request Guidelines

- Commits are short, imperative subjects; common prefixes include `chore:`, `rearch:`, and release subjects like `v0.1.3: ...`.
- Include a brief body when behavior changes; keep any `Co-Authored-By:` trailers if tooling adds them.
- PRs: describe intent, link issues, list test commands run (e.g., `bun run build`, `bun run test`), and include screenshots/log excerpts for Discord rendering changes.

## Configuration & Security

- Copy `.env.example` to `.env` for local runs; never commit tokens (e.g., `DISCORD_TOKEN`, `CP_TOKEN`).
- Local state/logs commonly live under `~/.control-plane/` (configurable via `CP_STATE_DIR`, `CP_LOG_DIR`).

## Control Plane API (curl)

Use the `x-cp-token` header for authentication when calling the Control Plane API directly:

```bash
# Get project list
curl -s 'http://127.0.0.1:18420/admin/wrkq/projects' -H 'x-cp-token: dev' | jq .

# Get tasks for a project
curl -s 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks' -H 'x-cp-token: dev' | jq .

# Update a task
curl -s -X PATCH 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks/<taskId>' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"state":"in_progress"}' | jq .
```

**Note:** Dev stack uses port 18420, stable stack uses port 8420.

## Validation

Run these after implementing to get immediate feedback:

- Tests: `bun run test`
- Build: `bun run typecheck`
- Lint: `bun run lint`

## Operational Notes

Learnings about how to run this project (updated by Ralph):
- If SQLite tests fail with `ERR_DLOPEN_FAILED` for better-sqlite3, run `bun install --force`.

## Codebase Patterns

Discovered patterns (updated by Ralph):

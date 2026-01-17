# Repository Guidelines

## Communication
Number questions for easier responses.

## Navigation
Run `just --list` in any project. Every project should have `just install`.

## Stackctl + Local Stack

Repo: `~/projects/stackctl` → installed to `~/.tooling/bin/stackctl`

Manages **dev** and **stable** stacks side-by-side. Stable lives in `~/.tooling/stacks/stable/<repo>` (branch `stable`), dev in `~/projects/<repo>` (branch `main`).

### Stack Components
- `rex`: control-plane + discord gateway + admin UI
- `webwrkq`: API + web UI
- `wrkq`: CLI + DB (shared canonical DB)
- `agent-spaces`: TS watcher + API + UI

### Ports (fixed, no auto-increment)
| Stack  | CP    | Admin | Spaces      | webwrkq     |
|--------|-------|-------|-------------|-------------|
| Stable | 8420  | 8430  | 8421/8422   | 8451/8450   |
| Dev    | 18420 | 18430 | 18421/18422 | 18451/18450 |

Vite servers use `--strictPort`.

### Env + State
- Templates: `~/.tooling/stacks/env/*.env`
- Generated: `~/.tooling/stacks/env/generated/*.env`
- `.env.local` symlinks to generated file
- `TOOL_STACK=dev|stable` injected (use `envPrefix: TOOL_` in Vite if needed)
- Canonical DB: `~/.control-plane/projects-wrkq.db`
- CP state/logs: `~/.control-plane/[dev/]state` and `~/.control-plane/[dev/]logs`

### SQLite Storage
CP uses SQLite (`control-plane.db`) with WAL mode. Don't symlink the DB directly—symlink the state dir or use `CP_STATE_DB_PATH`.

### Logs
- Files: `~/.tooling/stacks/logs/<stack>/stack-<stack>-*.log` (prefixed `[stack:service]`)
- tmux sessions: `stack-<stack>-<service>`

### Commands
```
stackctl init|up|down|restart|status|logs|doctor|clean|runs|cd|promote
```
Create cross-project tasks: `wrkq touch --project webwrkq inbox/new-task -t "Title"`

## Package Structure

```
packages/
├── control-plane/      # HTTP/WS server + core services
├── gateway-discord/    # Discord adapter
├── gateway-core/       # WS client + envelope helpers
├── protocol/           # Zod schemas
├── shared/             # Core types
├── hooks-runtime/      # Hook stdin parsing + HTTP client
├── hooks-bin/          # rex-hook binary
```
- `tests/`: integration/e2e (`tests/integration/*.test.js`, `tests/fixtures/*`)
- `docs/` + root `*.md`: architecture notes
- `dist/`: generated output per package

## Build & Test

```bash
bun install                    # Install deps
bun run build                  # TypeScript build
bun run dev                    # Watch + start CP
bun run start:cp               # Run control plane
bun run start:discord          # Run Discord gateway
bun run test                   # Build + run tests
bun run typecheck              # Type check
bun run lint[:fix]             # Biome lint
```

## Code Style
Biome: tabs, single quotes, semicolons, ~100 char lines. TypeScript strict mode.

## Testing
Node built-in runner (`node --test`). Tests in `tests/integration/*.test.js`. Prefer spinning up real CP on ephemeral port.

## Commits
Short imperative subjects with prefixes (`chore:`, `rearch:`, `v0.1.3:`). Brief body for behavior changes.

## Config
Copy `.env.example` to `.env`. Never commit tokens.

## Control Plane API

```bash
curl -s 'http://127.0.0.1:18420/admin/wrkq/projects' -H 'x-cp-token: dev' | jq .
curl -s 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks' -H 'x-cp-token: dev' | jq .
curl -s -X PATCH 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks/<taskId>' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{"state":"in_progress"}' | jq .
```

## Validation
After changes: `bun run test`, `bun run typecheck`, `bun run lint`

## Operational Notes
Learnings about how to run this project (updated by Ralph):
- If SQLite tests fail with `ERR_DLOPEN_FAILED` for better-sqlite3, run `bun install --force`.
- In sandboxed runs, `just install-force` uses `CP_TMP_DIR` to set temp/cache dirs for bun; `bun install --force` still needs network access, so rerun outside sandbox if it fails.
- If bun installs are blocked in the sandbox, `npm rebuild better-sqlite3` fixes ABI mismatches without network access.
- Integration tests fall back to binding `0.0.0.0` when `127.0.0.1` listen fails (override with `CP_BIND_HOST`/`CP_CLIENT_HOST` if needed).
- `bun run test` now probes TCP listen capability and skips integration tests when sandboxed listens are blocked.
- `bun run --filter @rex/admin-ui test:unit` can fail in sandbox with `esbuild` “service was stopped”; rerun outside sandbox or reinstall deps.
- Git writes in sandbox can fail with `Operation not permitted` on `.git/index.lock`; run git add/commit/tag outside the sandbox.

## Codebase Patterns
Discovered patterns (updated by Ralph):
- If control-plane tests fail with better-sqlite3 ABI errors, run `bun install --force` to rebuild native modules.

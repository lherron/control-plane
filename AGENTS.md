# Repository Guidelines



## WRKQ Usage Reference

** ALWAYS USE WRKQ TO TRACK YOUR TASK **

@WRKQ-USAGE.md

## Project Structure & Module Organization

- `packages/*`: TypeScript workspace packages (ESM). Core components include:
  - `packages/control-plane`: HTTP/WS server and core services.
  - `packages/gateway-discord`: Discord gateway adapter.
  - `packages/gateway-core`, `packages/protocol`, `packages/shared`: shared client/protocol/types.
  - `packages/hooks-runtime` + `packages/hooks-bin`: Claude Code hooks runtime and `rex-hook` entrypoint.
- `tests/`: integration + e2e utilities and fixtures (`tests/integration/*.test.js`, `tests/fixtures/*`).
- `docs/` and `*.md` at repo root: design/architecture notes.
- Build outputs land in `dist/` under each package; treat `dist/` as generated.

## Build, Test, and Development Commands

- `npm install`: install dependencies (uses npm workspaces).
- `npm run build`: TypeScript project build (`tsc --build`), emits `dist/`.
- `npm run dev`: watch TypeScript + start control-plane (see root `package.json`).
- `npm run start:cp`: run the control plane (`@lherron/control-plane`).
- `npm run start:discord`: run the Discord gateway (`@lherron/gateway-discord`).
- `npm test`: build then run Node’s test runner over `tests/integration/*.test.js`.
- `just up` / `just down` / `just status`: tmux-based local infra helpers (see `Justfile`).

## Coding Style & Naming Conventions

- Formatting/linting: Biome (`npm run lint`, `npm run lint:fix`).
- Defaults: tabs for indentation, single quotes, semicolons, ~100 char lines (see `biome.json`).
- TypeScript: `strict` enabled; prefer small modules and explicit types at boundaries.

## Testing Guidelines

- Framework: Node built-in test runner (`node --test`).
- Put new integration tests in `tests/integration/` and name them `*.test.js`.
- Prefer tests that spin up a real control plane on an ephemeral port (pattern in `tests/integration/cli.test.js`).

## Commit & Pull Request Guidelines

- Commits are short, imperative subjects; common prefixes include `chore:`, `rearch:`, and release subjects like `v0.1.3: ...`.
- Include a brief body when behavior changes; keep any `Co-Authored-By:` trailers if tooling adds them.
- PRs: describe intent, link issues, list test commands run (e.g., `npm run build`, `npm test`), and include screenshots/log excerpts for Discord rendering changes.

## Configuration & Security

- Copy `.env.example` to `.env` for local runs; never commit tokens (e.g., `DISCORD_TOKEN`, `REX_TOKEN`).
- Local state/logs commonly live under `~/.rex/` (configurable via `REX_STATE_DIR`, `REX_LOG_DIR`).

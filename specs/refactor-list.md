1) **Purge secrets + local state from the repo (this is not optional).**  
There’s a `.env.local.bak.20260104111245` sitting at the repo root containing live-looking Discord bot tokens. Even if this wasn’t committed to git, it’s in the project artifact you shared, which means it’s already “leaked” to anything that touched this zip. Rotate/replace those tokens immediately, delete the file, add ignore rules that catch backups (`.env.*`, `*.bak*`, etc.), and run a repo-wide secret scan (plus pre-commit/CI scanning) so this can’t happen again. Also consider moving `.rex/state-dev/*` out of the repo (or treating it explicitly as test fixtures) because it’s machine-local runtime state and will continuously create noisy diffs and accidental leaks.
**USER NOTE: Keys have been rotated, just need to rm .env.local.bak* and update gitignore**

2) **Pick one naming/config convention and finish the migration (project vs space, CP_* vs REX_*).**  
Right now the repo is carrying multiple eras simultaneously: server config reads `CP_*` (e.g., `CP_HOST`, `CP_TOKEN`), the terminal gateway reads `REX_*` (`REX_TOKEN`, `REX_CP_WS_URL`), the CLI uses `CP_TOKEN`, docs and code disagree on `--space` vs `--project`, and the Justfile commands don’t match current binaries. This guarantees “works on my machine” drift and wastes engineering time. Refactor target: a single canonical vocabulary + env var prefix + CLI flag set, with a thin compatibility layer for legacy aliases that logs deprecation warnings and can be deleted on a schedule.

**USER NOTE: Use CP_ for everything**

3) **Centralize auth + request plumbing (stop copy/pasting `tokenOk` and `if (!tokenOk) return 401`).**  
`tokenOk` exists in **7** different control-plane modules, and routes repeatedly re-implement the same “check header, return `{error:'unauthorized'}`” pattern. Replace this with a proper Express middleware (`requireAuth(authToken)`) applied once per router (`router.use(...)`), plus a shared helper for consistent error payloads. This will shrink yourFC and make it much harder to accidentally ship an unprotected endpoint.

4) **Break up the megafiles (they’re already too big to reason about).**  
Concrete offenders: `wrkq-router.ts` (~3920 LOC), `admin-router.ts` (~1824 LOC), `run-manager.ts` (~1790 LOC), `gateway-discord/src/index.ts` (~1312 LOC), plus multi-thousand-line React views. These aren’t “large files”; they’re *mini-codebases*. Refactor them into feature modules with explicit boundaries: route definitions should be thin adapters, domain logic lives in services/use-cases, and shared parsing/validation lives in one place. Add a hard rule (lint/CI) that blocks new code from making these files larger.

5) **Stop duplicating implementations for file vs SQLite backends (choose a default and deprecate the other).**  
You have parallel class families for file-backed and SQLite-backed storage (projects, catalogs, wrkq index, etc.). That doubles surface area, doubles tests, and guarantees behavior drift. If SQLite is the future (it looks like it is), refactor so “files” becomes *migration-only* + test fixture support, not a first-class runtime mode. The wrkq index is the clearest example: `services/wrkq-index.ts` and `db/repositories/wrkq-index-service.ts` duplicate types and logic—extract shared logic once and plug in persistence, or delete the legacy path.
**USER NOTE: SQLite is now the de facto standard, delete all the old file storage references, no more migrations are needed**

6) **Refactor `RunManager` into coherent components with an explicit state machine.**  
`RunManager` currently mixes: queueing, active run tracking, event ingestion, output truncation, tool history/approval state, persistence, and event emission. That’s too many responsibilities, which is why the file keeps growing. Split into at least: `RunQueue`, `RunLifecycleStateMachine` (explicit transitions + guards), `RunEventProjector` (turn session events into run mutations), `ToolHistoryTracker`, and `RunPersistence`. Keep “state transition logic” pure and testable; keep “I/O” in adapters.
**User Note: There is a detailed plan for this in specs/runmanager-refactor.md**

7) **Make runtime validation real (stop “validating” with Zod then using raw `req.body` / `.passthrough()` everywhere).**  
The admin router uses Zod but then effectively treats some complex fields as “whatever came in,” and `.passthrough()` is used as a substitute for a real discriminated union schema. That’s not validation; it’s “check one field exists.” Refactor to discriminated unions for things like `sessionBackend` and permission policy, and use `parseResult.data` consistently. Then mirror that on the client: the admin-ui `fetchWithAuth` returns `JSON.parse(text) as T` with zero runtime checks—so any server/client drift becomes a production bug instead of a dev-time error.

8) **Fix the admin UI’s “god components” (ProjectDetail/SessionDetail are unmaintainable as-is).**  
`ProjectDetail.tsx` (~2089 LOC) and `SessionDetail.tsx` (~1636 LOC) are doing too much: data fetching, polling, routing state, rendering tables, modals, forms, etc. Refactor by splitting each tab into its own component + hook layer, and move data fetching into a cache-aware client (React Query or similar) so you don’t reinvent caching/polling/error handling per view. Also stop building “aggregated views” client-side by fetching all sessions/bindings and filtering locally—either add server endpoints that return the aggregated shapes or accept the performance cost explicitly.

9) **Eliminate synchronous/blocking work on hot paths (you’re leaving performance landmines everywhere).**  
Examples: `appendFileSync` in the control-plane request logging middleware (sync disk write per request), `execSync` in the Discord gateway for Consul lookups, `better-sqlite3` everywhere (sync DB), and frequent child-process spawning for `wrkq` calls. This is fine at toy throughput and becomes painful under real concurrency. Refactor to async/streaming logging sinks (you already have logging sinks), cache config reads, and put `wrkq` calls behind a concurrency-limited queue with caching. Also fix the `wrkq-cli` close handling: it currently treats `code === null` (killed by signal) as success, which will cause intermittent “impossible” parse failures downstream.

10) **Tighten monorepo hygiene: one package manager, one lockfile, consistent build + docs.**  
You have both `package-lock.json` and `pnpm-lock.yaml`, plus scripts/docs that don’t match current CLI flags/env vars (e.g., Justfile invoking `gateway-terminal` with `--space` while the binary requires `--project`). Pick a single package manager and enforce it. Make docs executable (doctest-style or CI smoke checks) so they can’t silently rot.
**User Note: Migrate everything to bun.  However note that we still publish to npmjs. We do not need node compatibility - the npmjs package will use bun, it is assumed the users installing the package will have bun installed**
**Status:** Bun is now the canonical package manager (`bun.lock`), and npm/pnpm lockfiles are removed.

If you only do three things first: **(1) rotate/remove leaked tokens**, **(2) unify env vars + project/space naming**, **(3) split `wrkq-router` + centralize auth/error handling**. Everything else gets dramatically easier once those are fixed.

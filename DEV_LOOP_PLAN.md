# Dev Loop Plan — Materialized Skills/Hooks/Tools

This plan captures the agreed architecture and implementation steps for a materialized dev loop that supports iterative development of skills/hooks/tools with pi interactive testing, plus an optional control-plane (CP) materialized mode.

## Goals
- Support an iterative dev loop:
  1) Materialize CP project code to a filesystem directory
  2) Run pi interactive in that directory and edit files directly
  3) Dematerialize changes back into CP project storage
- Avoid `.pi/` in the materialized view (use clean `skills/`, `hooks/`, `tools/`).
- Provide explicit sync only (no watcher).
- Provide a CP mode to run from a materialized directory (bypass injection) for additional testing.

## Key pi behavior (from `~/tools/pi-mono`)
- Skills are discovered from:
  - `cwd/.pi/skills` (project-local)
  - `~/.pi/agent/skills` (global)
  - `skills.customDirectories` in settings
- Hooks are discovered from:
  - `cwd/.pi/hooks`
  - `~/.pi/agent/hooks`
- Custom tools are discovered from:
  - `cwd/.pi/tools`
  - `~/.pi/agent/tools`
- If `createAgentSession` is passed explicit `skills` or `hooks`, discovery is bypassed.

We’ll use explicit custom directories / paths to point pi at the materialized layout without relying on `.pi/`.

## Decisions (explicit)
- **Materialized layout**: no `.pi/` prefix
- **Deletions**: deleting files in materialized dir should **delete** in CP by default
- **CP materialized mode**: default `materializedCwd = project`
- **Sync**: explicit only (no watcher)
- **System prompt**: include a materialized `system-prompt.md` file
- **Justfile**: add `just unpack <project>` and `just pack <project>`

## Materialized layout
```
materialized/
  skills/<skill-name>/SKILL.md
  hooks/<hook-name>.ts
  tools/<tool-name>.ts
  system-prompt.md            # editable system prompt (optional)
  manifest.json               # codeId ↔ path, hash, enabled, priority, timestamps
```

### Manifest fields (proposal)
- `projectId`
- `version`
- `generatedAt`
- `entries[]`:
  - `codeId`
  - `kind`: `skill|hook|tool`
  - `name`
  - `path`
  - `contentHash`
  - `enabled`
  - `priority`
  - `lastMaterializedAt`
- Optional: `systemPromptHash`

## Materialize / Dematerialize
### Materialize
- Generate files from CP project code
- Write `manifest.json`
- Write `system-prompt.md` (if present in CP/prompt patches)

### Dematerialize (explicit)
- Read manifest + filesystem
- For each manifest entry:
  - If file changed → update CP code
  - If file missing → **delete** in CP (default)
- For new files not in manifest → create CP code entry
- Validate hook/tool TS using existing CP validation

## Dev loop (interactive)
1. `just unpack <project>`
2. Run pi interactive with paths pointing at materialized dir
   - Use a per-project agent dir to avoid global contamination:
     - `PI_CODING_AGENT_DIR=<materialized>/.rex/agent`
   - Populate `<materialized>/.rex/agent/settings.json` with:
     - `skills.customDirectories: ["<materialized>/skills"]`
     - `customTools: ["<materialized>/tools/*.ts"]`
     - `hooks: ["<materialized>/hooks/*.ts"]`
   - Launch:
     - `pi --append-system-prompt <materialized>/system-prompt.md`
     - (Optionally also pass explicit `--tool` / `--hook` for deterministic path loading)
3. Edit files directly in `materialized/`
4. `just pack <project>` to sync back into CP

## CP materialized mode (optional)
Add project config options:
```
sessionBackend: {
  kind: 'pi',
  codeSource: 'materialized',   // or 'injected' (default)
  materializedDir: '/path/to/materialized',
  materializedCwd: 'project'    // default
}
```
Behavior:
- If `codeSource=materialized`, CP reads skills/hooks/tools from `materializedDir` instead of injected code.
- `materializedCwd=project` by default: project root remains `cwd`, but skills/hooks/tools are loaded from the materialized dir.
- CP permission hook is still injected inline.

## Implementation plan
1) **Materialized layout + manifest + prompt file**
   - Add `ProjectCodeMaterializer` in CP
   - Implement `materialize()` and `dematerialize()`
   - Add system prompt sync (`system-prompt.md`)

2) **CP materialized mode**
   - Extend project config with `codeSource`, `materializedDir`, `materializedCwd`
   - In session-pi, if `codeSource=materialized`:
     - Load hooks/tools/skills from the materialized dir
     - Keep `cwd` = project root by default
     - Always include CP permission hook

3) **Justfile commands**
   - `just unpack <project>`: materialize + write manifest + prompt
   - `just pack <project>`: dematerialize + delete missing + sync prompt
   - Optional helper to launch pi interactive with correct settings

4) **Tests**
   - Materialize/dematerialize round-trip
   - Delete handling (file removed → code deleted)
   - System prompt sync
   - CP mode selection (injected vs materialized)

## Open items resolved
- Deletions: **delete**
- materializedCwd default: **project**
- Sync: **explicit**

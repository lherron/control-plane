- [x] Refresh control-plane dependencies for agent-spaces execution exports and verify build/test/lint.
- [x] Remove direct pi-coding-agent imports from session-pi by consuming re-exports from spaces-execution.
- [x] Validate control-plane session backends still wire agent-spaces materialization (pi-sdk + agent-sdk) and update tests if needed.

Notes:
- Stretch: keep control-plane packages from depending directly on agent-sdk/pi-sdk (now routed through spaces-execution).
- If control-plane tests fail with better-sqlite3 ABI errors, run `bun install --force` to rebuild native modules.

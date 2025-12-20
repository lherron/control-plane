# gateway-terminal (Ink TUI) — UI + Implementation Plan

This document defines the **design decisions** and a **phased implementation plan** for a new terminal-based Rex gateway called **`gateway-terminal`**, built with **Ink** (React TUI).

The terminal gateway is a first-class gateway (like Discord), not a debug tool: it can **start runs**, **send commands**, **approve/deny permissions**, and **observe runs initiated from other gateways**.

---

## 1) Scope

### 1.1 Goals (v1)

- Provide a **fully interactive** terminal UI for Rex:
  - Send prompts and `/rex` commands to the control-plane.
  - Approve/deny/always-allow permission requests.
- **Single project session** per terminal instance.
- Support two connection modes:
  - **Watch mode**: follow the project’s activity (focus one run at a time).
  - **Attach mode**: pin the UI to a specific `runId`.
- Show renders for runs started in **other gateways** (e.g., Discord) in real time.
- Make late-join/attach usable via a **snapshot** mechanism (see §4.3).

### 1.2 Non-goals (v1)

- Multi-project dashboard.
- Multiple run panes simultaneously.
- Rich Markdown rendering (we will render text well; not a full Markdown engine).
- Reliable playback of historical runs after control-plane restart (future: persist snapshots).

### 1.3 Success criteria

- Terminal can start a run for a configured project and see queued→progress→final.
- Terminal can attach to a run started in Discord and see the same renders.
- Terminal can approve a permission request and the run continues.
- UI remains stable (no JSON logs corrupting the Ink render).

---

## 2) UX design decisions

### 2.1 Interaction model

- The UI is always in one of three “primary focus” states:
  1) **Output focus** (scroll and inspect content)
  2) **Input focus** (type prompt/command)
  3) **Actions focus** (choose approval actions)
- Focus can be switched without losing state.

### 2.2 Modes and run focus

**Attach mode**
- User provides `--attach <runId>`.
- The UI pins to that run until exit.

**Watch mode**
- User provides `--watch` (or it’s the default when `--attach` is absent).
- The UI focuses **one run at a time**, chosen by a deterministic priority rule:
  - `permission` > `progress` > `queued` > `final/error`
  - tie-breaker: highest `frame.updatedAt`
- Watch mode may see multiple runs in flight (queued behind active). We will keep a **compact run summary** in the header (e.g., “2 queued”) but render only the focused run’s output.

**(Optional, v1.5) Run navigation**
- Add `[` / `]` to cycle the focus across known runs for the project.
- Add `p` to pin/unpin the current run in watch mode.

### 2.3 Layout (single screen)

Top-to-bottom layout (fixed regions):

1) **Header**
   - Connection indicator: connected / reconnecting / disconnected
   - `projectId`
   - mode: `watch` or `attach`
   - focused `runId` + `phase`
   - last update timestamp
   - (watch) brief counts: queued/progress/permission

2) **OutputArea**
   - Scrollable rendering of the focused run’s current `RenderFrame`
   - Optional “scrollback” of prior frames (v1 can be “current frame only”)

3) **Footer**
   - If `frame.actions?.length`: show **ActionBar**
   - Else: show **InputArea**
   - Status line: helpful hints (keys, focus, errors)

### 2.4 Keybindings (v1)

- `Ctrl+C`: exit
- `Tab`: cycle focus Output → Input → Actions
- Output focus:
  - `↑/↓`: scroll by 1 line
  - `PgUp/PgDn`: scroll by ~half screen
  - `Home/End`: jump to top/bottom
- Actions focus:
  - `←/→` (or `h/l`): select action
  - `Enter`: submit selected action
- Input focus:
  - `Enter`: send input
  - `Esc`: clear input (no send)

### 2.5 Input semantics (prompt vs command)

We mirror the Discord gateway pattern: commands are modeled via `NormalizedInput.inputKind === 'command'`.

- If the user types a line beginning with `/rex`:
  - Parse `/rex <name> [args...]`
  - Send `NormalizedInput` with:
    - `inputKind: 'command'`
    - `command: { name, args }`
- Otherwise:
  - Treat as a normal prompt:
    - `inputKind: 'message'`

Initial commands to support (control-plane already implements these):
- `/rex status`
- `/rex restart`

(Optional later) Provide a local `/help` that does not hit the control-plane.

### 2.6 Render mapping (RenderBlock → Ink)

We render `RenderFrame` as a vertical list:

- `title` (if present): bold
- `statusLine` (if present): dim
- For each block:
  - `markdown`: render as plain text (wrap naturally)
  - `code`: bordered box; optional language label; monospace-ish feel via styling
  - `kv`: aligned columns; bold key; value wraps
  - `progress_list`:
    - running: spinner + text
    - done: checkmark + text
    - fail: cross + text

**Markdown tables**
- If a markdown block contains `| ... |` table lines, we will run `padMarkdownTables()` (already exists in `@rex/shared`) and render it as a `code`-style box for alignment.

### 2.7 Actions and permission UX

When `frame.actions` is present:
- Default focus is **Actions** (so approvals are fast).
- ActionBar shows 1 row of “buttons” styled by `action.kind` / `action.style`.
- Actions are submitted via `gateway.action`.

Important nuance:
- Permission requests currently generate action IDs like `perm:<id>:allow|deny|always`.
- Approving from terminal will work, but **the Discord permission message may not auto-delete** unless we implement cross-gateway delete handling (explicitly tracked as follow-up work; see §4.5).

### 2.8 Connection states

- Disconnected: show banner + disable input/actions (or allow typing locally but block submit).
- Reconnecting: show banner + backoff timer.
- Connected: normal operation.

We will show the last known render frame even when disconnected.

### 2.9 Logging strategy (must not break Ink)

Ink uses stdout for rendering. Any structured logs written to stdout will corrupt the UI.

Decision:
- `gateway-terminal` logs must go to **stderr** and/or a **file sink**, never stdout.
- Prefer:
  - a dedicated stderr sink (new in `@rex/shared`), or
  - configure `createLogger({ sinks: [...] })` to avoid `StdoutSink`.

---

## 3) Terminal gateway architecture

### 3.1 Package layout

```
packages/gateway-terminal/
  package.json
  tsconfig.json
  src/
    index.tsx              # CLI entrypoint (commander + ink render)
    App.tsx                # Root layout + focus manager
    hooks/
      useGatewayConnection.ts
      useRunFocus.ts       # focus algorithm for watch mode
    components/
      Header.tsx
      OutputArea.tsx
      BlockRenderer.tsx
      InputArea.tsx
      ActionBar.tsx
      StatusLine.tsx
    render/
      frameToLines.ts      # RenderFrame -> line model for scrolling
      format.ts            # table detection, wrapping helpers
```

### 3.2 Dependencies

- Runtime:
  - `ink`
  - `ink-text-input`
  - `ink-spinner`
  - `react`
  - `commander`
  - internal: `@rex/gateway-core`, `@rex/protocol`, `@rex/shared`
- Dev:
  - `@types/react`

### 3.3 CLI contract

Binary name:
- `rex-gateway-terminal`

Flags:
- `--project <projectId>` (required)
- `--watch` (default when `--attach` is omitted)
- `--attach <runId>`
- `--ws <url>` (optional override of `REX_CP_WS_URL`)
- `--gateway-id <id>` (optional override of `REX_GATEWAY_ID`)

Environment variables:
- `REX_CP_WS_URL` (required unless `--ws`)
- `REX_TOKEN` (required for auth)
- `REX_GATEWAY_ID` (optional default `terminal-<uuid8>`)

### 3.4 Gateway identity, UI handles, and conversation shape

For terminal-originated inputs:
- `conversation.kind: 'terminal'`
- `conversation.userId: <local username>` (best-effort)
- `ui.kind: 'stream'`
- `ui.id: 'main'` (configurable later)

Rationale:
- Terminal has no channel/thread concept.
- `UiHandle.kind:'stream'` already exists in the protocol and is ideal for a TUI.

---

## 4) Control-plane + protocol changes (for cross-gateway watch/attach)

### 4.1 New message: `gateway.subscribe`

We add a new gateway-to-control-plane message:
- type: `gateway.subscribe`
- payload:
  - `projectId`
  - `mode: 'watch' | 'attach'`
  - `runId?` (required if `attach`)
  - `streamId?` (default `'main'`)
  - `wantSnapshot?` (default `true`)

Rationale:
- This avoids reusing bindings (bindings are “conversation -> project”, but watch/attach is “gateway wants renders for project/run”).
- It enables late-join/attach via snapshot.

### 4.2 Broadcast rule: subscribers must receive terminal-safe UI handles

When the control-plane broadcasts a `cp.render` to a subscriber, it must *not* reuse the origin `ui` (e.g., Discord channel).

Decision:
- For each subscriber gateway, construct a new `UiHandle` targeted to that gateway:
  - `UiHandle = { gatewayId: subscriberGatewayId, kind: 'stream', id: streamId }`

This prevents “cross-gateway UI identity leaks” and allows terminal rendering without Discord identifiers.

### 4.3 Snapshot support (required)

Attach and late-join need an immediate state snapshot.

Decision:
- Control-plane keeps an **in-memory last-frame cache**:
  - key: `(projectId, runId)`
  - value: `{ ui: UiHandle (origin), frame: RenderFrame }` (store frame; ui only if useful)
- When receiving `gateway.subscribe` with `wantSnapshot`:
  - `attach`: send cached frame for `(projectId, runId)` if present; else send an error frame explaining “unknown run”
  - `watch`: send cached frame for the currently-focused run (heuristic: best frame for project, or active run if RunManager exposes it)

Memory bounds (v1):
- Keep up to `N` runs per project (LRU), e.g. `N=50`.
- Evict on overflow.

### 4.4 Where to integrate in control-plane

Best factoring:
- Create a small “render hub” in control-plane responsible for:
  - recording last frames
  - broadcasting renders to subscribers
  - responding to subscribe snapshots

Wire it so `RunManager` and `PermissionManager` call the hub rather than calling `GatewayServer.sendRender` directly.

### 4.5 Permission deletion nuance (explicitly tracked)

Current behavior:
- On approval, `PermissionManager` calls `sendDelete(action.ui)`, where `action.ui` is the gateway UI handle that submitted the action.

Implication:
- If terminal approves a permission request that was displayed in Discord, the terminal’s `action.ui` cannot identify the Discord message to delete.

Plan options:
- v1: accept this (decision works; Discord prompt may remain).
- v1.5: introduce a permission “dialog handle” that is stable and independently deletable:
  - Store the actual permission message UI handle created by the origin gateway.
  - Delete using that stored handle, not `action.ui`.
  - Requires the gateway to report/confirm the real message ID (Discord currently sends a placeholder for permission UI).

---

## 5) Phased implementation plan

Each phase has **deliverables**, **acceptance criteria**, and **tests**.

### Phase 1 — Protocol + control-plane subscribe/broadcast + snapshot

Deliverables:
- Add `gateway.subscribe` schema to `@rex/protocol`.
- Add types to `@rex/shared`.
- Implement subscription tracking in control-plane.
- Implement terminal-safe `UiHandle.kind:'stream'` fan-out.
- Implement in-memory last-frame cache + snapshot-on-subscribe.

Acceptance:
- A test gateway can subscribe and immediately receive the latest frame.
- A subscriber receives renders for runs initiated by a different gateway.

Tests:
- New integration test (patterned after existing WS tests) that:
  - connects two gateways (producer + subscriber)
  - starts/injects a run to produce `cp.render`
  - asserts subscriber receives `cp.render` with `ui.gatewayId === subscriberGatewayId` and `ui.kind === 'stream'`
  - asserts subscribe triggers snapshot delivery

Risks:
- Incorrect UI handle targeting causes renders to be sent to the wrong gateway.
- Snapshot cache growth (mitigated by LRU bounds).

### Phase 2 — `@rex/gateway-terminal` scaffolding

Deliverables:
- `packages/gateway-terminal` with build scripts consistent with other packages.
- Root `tsconfig.json` updated with project reference.
- Workspace builds successfully.

Acceptance:
- `npm run build` includes the new package.

### Phase 3 — Minimal terminal gateway (connect + subscribe + render text)

Deliverables:
- CLI parses args and connects via `GatewayWsClient`.
- Sends `gateway.hello` and `gateway.subscribe`.
- Displays connection status + most recent frame textually in Ink.

Acceptance:
- Terminal prints/updates on incoming frames without corrupting the screen.
- Late-join attach shows snapshot immediately.

Tests:
- Manual smoke: connect to local control-plane; verify snapshot + updates.

### Phase 4 — Full UI layout + rendering blocks + scrolling

Deliverables:
- Implement Header, OutputArea, BlockRenderer, StatusLine.
- Implement `frameToLines` line model and scroll offset.
- Render all `RenderBlock` variants.

Acceptance:
- Permission frames show code blocks and actions clearly.
- Output is readable in narrow terminals (graceful wrapping).

### Phase 5 — Input + commands + action submission

Deliverables:
- InputArea with `/rex` parsing and prompt sending.
- ActionBar with keyboard navigation.
- Send `gateway.input` and `gateway.action`.
- Handle `mustAck` by sending `cp.ack`.

Acceptance:
- Starting a run from terminal works.
- Approving a permission from terminal continues the run.

### Phase 6 — Reliability + polish

Deliverables:
- Reconnect with backoff + resubscribe.
- Disable input/actions on disconnect (or queue and replay after reconnect; optional).
- Logging to stderr/file only.
- Helpful hints in StatusLine.
- Docs: basic usage + env vars.

Acceptance:
- Terminal recovers from control-plane restart without crashing.
- No stdout logs interfere with Ink rendering.

---

## 6) Testing strategy (beyond phase gates)

### 6.1 Integration tests (recommended minimum)

- `gateway.subscribe` snapshot + broadcast correctness:
  - subscribe in watch mode, receive snapshot and subsequent renders
  - subscribe in attach mode, receive snapshot for runId
  - verify fan-out UI handle is rewritten for subscriber gateway

### 6.2 Manual test checklist

- Start control-plane + discord gateway, then:
  - run initiated from Discord appears in terminal watch mode
  - terminal attach to a runId shows output immediately
  - permission request can be approved from terminal
  - terminal can run `/rex status` and see response frame

---

## 7) Future enhancements (post-v1)

- Multi-run navigation in watch mode (run list + cycling).
- Persist snapshots to `stateDir` so attach works after restarts.
- Add `cp.toast` for discrete events (permission decision, run started) without re-rendering the whole frame.
- Rich markdown: headings, lists, links; or use a small markdown-to-ANSI renderer.
- Optional attachments for terminal inputs (file -> `AttachmentRef.kind:'file'`).


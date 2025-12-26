# Core Data Structures (CP + Gateway)

All types are defined in `packages/shared/src/types.ts` and `packages/shared/src/events.ts`.
This file summarizes only the fields relevant to debugging.

## Project
**ProjectConfig**
- `projectId: string`
- `rootDir: string`
- `createdAt: number`
- `permissionPolicy?: { alwaysAllowTools?: string[] }`
- `sessionBackend?: SessionBackendConfig`

## Binding
**Binding** (maps a conversation -> project, optionally session)
- `bindingId: string`
- `gatewayId: string`
- `conversation: { kind, workspaceId?, channelId?, threadId?, userId? }`
- `projectId: string`
- `sessionId?: string` (forces a specific CP session)
- `createdAt: number`

## Session
**SessionRecord** (CP canonical)
- `sessionId: string`
- `projectId: string`
- `status: 'active' | 'archived'`
- `createdAt`, `lastActivityAt`
- `backendKind: 'agent-sdk' | 'pi' | 'playback' | 'mock'`
- `backend?: { sessionId?: string; sessionPath?: string }`
- `gatewayMeta?: { discord?: { channelId?, threadId? } }`

## Backend
**SessionBackendConfig** (per project)
- `kind: 'agent-sdk' | 'pi' | 'playback' | 'mock'`
- `pi` options: `model?`, `provider?`, `thinkingLevel?`, `additionalTools?`, `persistSessions?`
- `playback` options: `recordingId`, `speed?`, `maxDelayMs?`, `loop?`

## Run
**Run** (live)
- `runId`, `projectId`, `sessionId?`
- `status: queued | injecting | running | awaiting_permission | completed | failed | cancelled`
- `createdAt`, `completedAt?`
- `input: NormalizedInput` (original user input)
- `progress?: { toolUseId?, lastMessage? }`
- `toolHistory?: ToolHistoryEntry[]`
- `finalOutput?`, `error?`

**RunDetail** (persisted snapshot)
- same identifiers/status + summarized `input` and `response` (possibly truncated)

## Input / UI handles
**NormalizedInput**
- `gatewayId`, `projectId`, `content`, `receivedAt`
- `conversation` (channel/thread/user metadata)
- `ui` (message/thread/stream handle)
- `attachments?`, `inputKind?`, `command?`

**UiHandle**
- `kind: 'message' | 'thread' | 'stream'`
- `id`, `gatewayId`, `channelId?`, `threadId?`

## Session events (RexSessionEvent)
Core event families (used by gateways):
- Run lifecycle: `run_queued`, `run_started`, `run_completed`, `run_failed`, `run_cancelled`
- Agent lifecycle: `agent_start`, `agent_end`, `turn_start`, `turn_end`
- Messages: `message_start`, `message_update`, `message_end`
- Tools: `tool_execution_start`, `tool_execution_update`, `tool_execution_end`
- Permissions: `permission_request`, `permission_decision`

## Ledger events (recent, in-memory)
- `gateway.input`, `run.state`, `hook.event`, `perm.request`, `perm.decision`, `oob`, `session`

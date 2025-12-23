# Backfill + Replay Tool (Design)

This document defines the architecture for a tool that **backfills run history** and **generates replayable recordings** from source JSONL/session files produced by **pi** and **agent-sdk**.

## Goals

- Backfill **RunDetail** data (tool inputs/outputs, response text, timings).
- Generate **TapeEventV1** recordings for the existing playback backend.
- Support **pi** + **agent-sdk** sources with a unified pipeline.
- Be **idempotent** and resumable on large JSONL files.

## Non-Goals (v1)

- Perfect reconstruction of UI render state.
- Rehydrating missing data that never existed in source logs.
- Live backfill from in-flight sessions (can be added later).

## High-Level Flow

```
Source JSONL → Parser → Normalizer → Segmenter →
  ├─ RunAssembler → RunHistoryWriter
  └─ TapeWriter   → RecordingsRepository
```

## Source Formats

### pi JSONL
- Location (default): `REX_STATE_DIR/pi/<projectId>.jsonl`
- Stream contains agent session events in pi format.

### agent-sdk JSONL / transcript
- Path is backend-specific; requires explicit `--source` or discovery rules.

## Normalized Event Model

All inputs map to a single event model used by the pipeline.

```ts
type NormalizedEvent = {
	projectId: string;
	sessionId?: string;
	ts: number;
	kind:
		| 'user_message'
		| 'assistant_message'
		| 'tool_start'
		| 'tool_end'
		| 'stop'
		| 'notice';
	toolUseId?: string;
	toolName?: string;
	toolInput?: unknown;
	toolOutput?: unknown;
	content?: string;
	isError?: boolean;
	raw?: unknown;
};
```

## Segmentation (Run Boundaries)

- **Start:** first user message or explicit `UserPromptSubmit`.
- **End:** `stop` / `agent_end` / final assistant message.
- Supports multiple runs per file.

## Run Assembly

Builds `RunDetail` with:

- `createdAt` / `completedAt`: from event timestamps.
- `input.content`: from the first user message in the run.
- `response.content`: from last assistant message or Stop-derived response.
- `toolHistory`: constructed from `tool_start` / `tool_end` pairs.
- `status`: `completed` unless a stop event indicates error.

## Recording Generation (Replay)

Generate `TapeEventV1` events using the existing recording format.

- `tool_start` → `PreToolUse`
- `tool_end`   → `PostToolUse`
- `stop`       → `Stop` (+ derived last_response when available)

Playback backend can already consume these recordings.

## Idempotency & Resume

Maintain a backfill index at:
`REX_STATE_DIR/backfill/index.json`

Suggested fields:

```json
{
  "sourcePath": "...",
  "mtime": 0,
  "size": 0,
  "sha256": "...",
  "lastOffset": 0,
  "lastSeq": 0
}
```

- Skip already-processed segments.
- Resume from byte offset for large JSONL files.

## CLI Sketch

```
rex backfill \
  --backend pi \
  --project rex-rearch \
  --source ~/.rex/state/pi/rex-rearch.jsonl \
  --write-runs \
  --write-recording \
  --recording-name "pi import 2025-12-22" \
  --dry-run
```

Options:
- `--backend pi|agent-sdk`
- `--project <id>`
- `--session <id>` (filter)
- `--source <path>`
- `--write-runs` / `--write-recording`
- `--recording-name <name>`
- `--since <timestamp>`
- `--dry-run`

## Suggested Module Layout

```
packages/control-plane/src/backfill/
  index.ts
  types.ts
  source-locator.ts
  normalizer.ts
  segmenter.ts
  run-assembler.ts
  parsers/
    pi-jsonl.ts
    agent-sdk-jsonl.ts
  writers/
    run-history-writer.ts
    recording-writer.ts
```

## Open Questions

- Where agent-sdk transcripts are stored by default.
- Whether any private fields should be redacted in backfill output.
- Whether to de-dupe runs by a deterministic hash or external index.

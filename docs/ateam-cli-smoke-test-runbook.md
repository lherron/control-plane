# ATeam CLI E2E Smoke Test Runbook

End-to-end smoke test for the `ateam` CLI tool. This runbook performs **real operations** against a live control plane - creating roster members, executing agent runs, and verifying actual output content.

## Prerequisites

### 1. Control Plane Running

```bash
just status
# Or start with:
just up
```

### 2. CLI Available

```bash
# From packages/cli directory, link the CLI globally
cd packages/cli && bun link

# Verify CLI works
ateam --help
```

### 3. Test Project Exists

```bash
ateam project list
# Identify a project to use (e.g., "control-plane")
```

### 4. Check Available ASP Targets

The role name must match a valid ASP target defined in `asp-targets.toml`:

```bash
# Common targets: smokey, clod, hannibal, coordinator, triager, implementer, reviewer, tester
# Check your project's asp-targets.toml for available targets
```

## Variable Setup

```bash
# Adjust these for your environment
export PROJECT="control-plane"  # Use a real project

# Generate unique smoke ID for this test run
export SMOKE_ID="SMOKE-$(date +%s)"
echo "Using SMOKE_ID: $SMOKE_ID"

# Set project context
ateam ctx use $PROJECT
```

## Important Notes

- **Real Operations**: This runbook creates and deletes actual roster members and runs
- **ASP Targets**: The `--role` parameter must match a valid ASP target name (e.g., `smokey`, not arbitrary names like `worker`)
- **Persona vs Role**: The CLI operates on `persona` (unique identifier), which defaults to the `roleName` if not explicitly set
- **Session State**: Tests verify session continuity - the agent must remember previous context
- **Output Validation**: We validate that agent output contains our exact smoke ID, not just "returns data"

---

## Phase 1: Context & Connectivity

### Test 1.1: Check System Status

```bash
ateam status
```

**Validate:**
- `uptime` is a number > 0
- `serverTime` is present

### Test 1.2: Set Project Context

```bash
ateam ctx use $PROJECT
```

**Validate:**
- Command succeeds with `"success": true`

### Test 1.3: Verify Context Persisted

```bash
ateam ctx show
```

**Validate:**
- `projectId` equals `$PROJECT`
- `source` equals `"persisted"`

### Test 1.4: Get Project Config

```bash
ateam project get
```

**Validate:**
- `projectId` equals `$PROJECT`
- `sessionBackend` object exists

---

## Phase 2: Roster Lifecycle

### Test 2.1: Create Test Agent

> **Important**: The `--role` must match a valid ASP target (e.g., `smokey`), not an arbitrary name.

```bash
ateam roster set smokey --role smokey --state active --model sonnet
```

**Validate:**
- `persona` equals `"smokey"`
- `roleName` equals `"smokey"`
- `state` equals `"active"`

### Test 2.2: Verify Agent Created

```bash
ateam roster get smokey
```

**Validate:**
- All fields match Test 2.1

### Test 2.3: Pause Agent

```bash
ateam roster pause smokey
```

**Validate:**
- Response shows `state` changed

### Test 2.4: Verify Agent Paused

```bash
ateam roster get smokey | jq '.state'
```

**Validate:**
- `state` equals `"paused"`

### Test 2.5: Resume Agent

```bash
ateam roster resume smokey
```

**Validate:**
- Command succeeds

### Test 2.6: Verify Agent in Roster List

```bash
ateam roster list | jq '.[] | select(.persona == "smokey") | {persona, state}'
```

**Validate:**
- `persona` equals `"smokey"` AND `state` equals `"active"`

---

## Phase 3: Run Execution

### Test 3.1: Execute Run with Wait

This is the core E2E test - we send a prompt and verify the agent actually processes it.

```bash
ateam run turn smokey --prompt "Echo back exactly: $SMOKE_ID" --wait --timeout-ms 120000
```

**Capture:**
```bash
RUN_ID="<paste runId from output>"
SESSION_ID="<paste sessionId from output>"
```

**Validate:**
- `runId` is non-empty
- `status` equals `"completed"`
- `sessionId` is non-empty

### Test 3.2: Get Run Details and Verify Output

> **Note**: Use `run get` to see the response content. The `run output` command is for file artifacts, not conversation responses.

```bash
ateam run get $RUN_ID
```

**Validate:**
- `runId` equals `$RUN_ID`
- `status` equals `"completed"`
- `response.content` contains the literal string `$SMOKE_ID`

### Test 3.3: Verify Run Events Captured

```bash
ateam run events $RUN_ID
```

**Validate:**
- Array length > 0
- Contains events including `run_queued`, `message_start`, `message_end`, `run_completed`

---

## Phase 4: Session Continuity

### Test 4.1: Execute Follow-up in Same Session

```bash
ateam run turn smokey --prompt "What was the exact code I asked you to echo in my previous message?" --session-policy resume-or-new --wait --timeout-ms 120000
```

**Capture:**
```bash
RUN_ID_2="<paste runId from output>"
SESSION_ID_2="<paste sessionId from output>"
```

**Validate:**
- `status` equals `"completed"`
- `sessionId` equals `$SESSION_ID` (same session as Test 3.1)

### Test 4.2: Verify Session Memory

```bash
ateam run get $RUN_ID_2 | jq '.response.content'
```

**Validate:**
- Response content contains `$SMOKE_ID` - proves the agent remembered the previous conversation

---

## Phase 5: Outputs/Artifacts

### Test 5.1: List Outputs

> **Note**: List outputs without persona filter, then find the one matching our session.

```bash
ateam outputs list | jq '.[] | select(.sessionId == "'$SESSION_ID'")'
```

**Capture:**
```bash
OUTPUT_ID="<paste an outputId from the list>"
```

**Validate:**
- At least one output exists with our `sessionId`
- `kind` equals `"session_log"`

### Test 5.2: Get Output Metadata

```bash
ateam outputs get $OUTPUT_ID
```

**Validate:**
- `outputId` equals `$OUTPUT_ID`
- `sessionId` matches our session
- `resolvedPath` points to a valid file

### Test 5.3: Cat Output Content

```bash
ateam outputs cat $OUTPUT_ID | head -20
```

**Validate:**
- Content is JSONL format
- Content contains `$SMOKE_ID` in message payloads

---

## Phase 6: Coordination Primitives

> **Prerequisites**: Claims require agentchat to be synced first. Run `ateam chat sync` before testing claims.

> **Known Issue**: Claims may return 500 errors if agentchat is not properly configured. This phase may need to be skipped.

### Test 6.1: Sync Agentchat First

```bash
ateam chat sync
```

### Test 6.2: Acquire Lock

> **Note**: Lock keys cannot contain colons (`:`). Use hyphens instead.

```bash
LOCK_KEY="smoke-lock-$SMOKE_ID"
ateam claim acquire --key "$LOCK_KEY" --reason "E2E smoke test" --ttl 60
```

**Validate:**
- `key` equals `$LOCK_KEY`
- `holder` is non-empty
- `expiresAt` is in the future

### Test 6.3: Verify Lock in List

```bash
ateam claim list
```

**Validate:**
- `claims` array contains object with our `key`

### Test 6.4: Release Lock

```bash
ateam claim release --key "$LOCK_KEY"
```

**Validate:**
- Command succeeds

---

## Phase 7: Chat Integration

> **Note**: Chat send requires `--from` to specify the sender persona.

### Test 7.1: Sync Roster to Agentchat

```bash
ateam chat sync
```

**Validate:**
- `synced` count matches roster size

### Test 7.2: Verify Agent in Chat Agents

```bash
ateam chat agents | jq '.agents[] | select(.metadata.persona == "smokey")'
```

**Validate:**
- Agent with `persona: "smokey"` exists

### Test 7.3: Send Chat Message

> **Important**: The `--from` parameter is required to identify the sender.

```bash
# Use another roster member as the sender
SENDER=$(ateam roster list | jq -r '.[0].persona')
ateam chat send smokey --content "Ping $SMOKE_ID" --from $SENDER
```

**Validate:**
- `messageId` is non-empty
- `deliveryCount` >= 1

---

## Phase 8: Run Control (Cancel)

### Test 8.1: Start Long-Running Task

```bash
ateam run turn smokey --prompt "Count from 1 to 1000, printing one number per line. Wait 1 second between each number."
```

**Capture:**
```bash
RUN_ID_CANCEL="<paste runId from output>"
```

**Validate:**
- `runId` is non-empty
- `status` is `"running"` (NOT `"completed"`)

### Test 8.2: Verify Run is Active

```bash
ateam run status $RUN_ID_CANCEL
```

**Validate:**
- `status` is `"running"`

### Test 8.3: Cancel the Run

```bash
ateam run cancel $RUN_ID_CANCEL --yes
```

**Validate:**
- `ok` equals `true`
- `status` equals `"cancelled"`

### Test 8.4: Verify Run Cancelled

```bash
ateam run get $RUN_ID_CANCEL | jq '.status'
```

**Validate:**
- `status` equals `"cancelled"`

---

## Phase 9: Cleanup

### Test 9.1: Clear Agent Session

```bash
ateam roster clear-session smokey --yes
```

**Validate:**
- `success` equals `true`

### Test 9.2: Delete Test Agent

```bash
ateam roster delete smokey --yes
```

**Validate:**
- `success` equals `true`

### Test 9.3: Verify Agent Deleted

```bash
ateam roster list | jq '.[] | select(.persona == "smokey")'
```

**Validate:**
- No output (agent not in list)

### Test 9.4: Clear Context

```bash
ateam ctx clear
```

**Validate:**
- `success` equals `true`

---

## Success Criteria

| Phase | Test | Criteria |
|-------|------|----------|
| 1 | Connectivity | Status returns uptime > 0, context persists correctly |
| 2 | Roster CRUD | Agent created with valid ASP target, paused, resumed, visible in list |
| 3 | Run Execution | Run completes, **response.content contains exact smoke ID** |
| 4 | Session Memory | Follow-up run recalls smoke ID from previous turn (same sessionId) |
| 5 | Outputs | Session log exists, cat returns JSONL with smoke ID |
| 6 | Claims | Lock acquired (if agentchat configured), released |
| 7 | Chat | Agent synced, message sent with --from parameter |
| 8 | Cancel | Run started, cancelled, status reflects cancellation |
| 9 | Cleanup | Agent deleted, not in roster list |

---

## Troubleshooting

### "Connection refused" on ateam commands

Control plane is not running.

```bash
just status
just up
```

### "Target not found in asp-targets.toml"

The `--role` parameter must match a valid ASP target name. Check available targets:

```bash
ateam roster set smokey --role worker --fail-with-body
# Error will show available targets
```

Use one of the listed targets (e.g., `smokey`, `clod`, `hannibal`).

### "Project not found"

The PROJECT variable doesn't match an existing project.

```bash
ateam project list
# Use a projectId from the output
ateam ctx use <valid-project-id>
```

### Run times out waiting for completion

The agent backend may be misconfigured or the model is unavailable.

```bash
# Check project backend config
ateam project get | jq '.sessionBackend'

# Check for errors in control plane logs
just logs
```

### "smokey" already exists

A previous test run didn't clean up. Delete manually:

```bash
ateam roster delete smokey --yes
```

### "run output" returns "no output"

This is expected - `run output` is for file artifacts, not conversation responses. Use `run get` to see the response:

```bash
ateam run get $RUN_ID | jq '.response.content'
```

### Session continuity fails (agent doesn't remember smoke ID)

Check that `--session-policy resume-or-new` is being used and that the sessionId matches.

```bash
# Verify both runs have the same sessionId
ateam run get $RUN_ID | jq '.sessionId'
ateam run get $RUN_ID_2 | jq '.sessionId'
```

### Claims return 500 error

Claims require agentchat to be configured and synced:

```bash
ateam chat sync
ateam chat agents  # Verify agents are registered
```

Also ensure the lock key doesn't contain colons (`:`).

### Chat send fails with "FOREIGN KEY constraint"

The `--from` parameter is required:

```bash
# Get a valid sender persona
SENDER=$(ateam roster list | jq -r '.[0].persona')
ateam chat send smokey --content "message" --from $SENDER
```

---

## Operational Notes

*Findings from the 2026-01-27 smoke test run.*

### Timing

- **Total runtime**: ~5 minutes for all phases
- **Run execution**: ~3-4 seconds per agent turn (simple echo prompts)
- **Session continuity test**: Agent recalled previous context correctly

### CLI Rebuild

After any CLI code changes, rebuild before testing:

```bash
cd packages/cli && bun run build
```

The `bun link` command creates symlinks to the built artifacts, so rebuilding updates the global `ateam` command automatically.

### Using ghostchat for Debugging

When encountering CLI issues, use `ghostchat` to collaborate with other Claude instances:

```bash
ghostchat info          # Show your identity
ghostchat list          # List available agents
ghostchat send <agent> "description of issue"
```

This was essential for real-time bug fixes during the smoke test.

### Test Data Isolation

The `SMOKE_ID` pattern (`SMOKE-<timestamp>`) works well for:
- Identifying test artifacts in logs
- Verifying exact string matching in agent responses
- Filtering outputs to specific test runs

### Known Backend Issues

1. **Claims 500 error**: The `claim acquire` command returns internal server errors even after `chat sync`. This appears to be a backend issue, not a CLI issue. Investigation needed in control-plane server code.

2. **Model used**: Tests ran against `claude-opus-4-5-20251101` (the project's configured model). Simpler models like `sonnet` may be faster for smoke testing.

### What the Tests Actually Verified

| Test | What it proves |
|------|----------------|
| Echo prompt | Agent receives and processes user input |
| Session memory | Context persists across turns (same sessionId) |
| Run events | Event stream captures full execution lifecycle |
| Cancel | Runs can be interrupted mid-execution |
| Outputs cat | Session logs are stored and retrievable |

### Cleanup Verification

Always verify cleanup succeeded:

```bash
# Should return empty or not include "smokey"
ateam roster list | jq '.[].persona'
```

If `smokey` persists, the test agent wasn't properly deleted and will interfere with subsequent runs.

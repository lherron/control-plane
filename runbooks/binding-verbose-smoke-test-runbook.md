# Binding Verbose Flag Smoke Test Runbook

Validates the `verbose` flag on gateway bindings: API roundtrip, rendering behavior, and per-binding isolation.

## Feature Summary

Bindings now have an optional `verbose?: boolean` field:
- `verbose=true` (default): Full verbose rendering (tool calls, streaming progress, status lines)
- `verbose=false`: Only final LLM response text (no tool blocks, no progress indicators)

Verbosity is resolved **per-run** at input time, so two bindings on the same project with different verbose settings render correctly in isolation.

## Prerequisites

1. **Read the MOTD first:**
   ```bash
   cat ~/praesidium/AGENT_MOTD.md
   ```

2. **Verify services are running:**
   ```bash
   stackctl status dev
   ```

   **Expected:** All services show checkmarks, including:
   - `stack-dev-rex-cp` (Control Plane)
   - `stack-dev-rex-gateway` (Discord Gateway)

3. **Verify CP is responding:**
   ```bash
   curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq '.serverTime'
   ```

4. **Verify DB migration 032 is applied:**
   ```bash
   sqlite3 ~/praesidium/var/db/control-plane.db "SELECT name FROM sqlite_master WHERE type='table' AND name='bindings';" && \
   sqlite3 ~/praesidium/var/db/control-plane.db "PRAGMA table_info(bindings);" | grep -q verbose && echo "verbose column: OK" || echo "verbose column: MISSING"
   ```

## Variables

```bash
# Core variables
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"

# Real project with Discord binding
PROJECT="rex-throne"

# Primary test channel (existing binding)
CHANNEL_PRIMARY="1450244145217015961"  # #rex

# Secondary test channel for isolation test (use a different bound channel)
# NOTE: Update this to an actual secondary channel bound to the same project
CHANNEL_SECONDARY="1455324822623092856"  # #agent-spaces (or another test channel)
PROJECT_SECONDARY="agent-spaces"

# Test identifier
SMOKE_ID="verbose-smoke-$(date +%s)"
echo "SMOKE_ID=$SMOKE_ID"
```

---

## Test 1: Verify Existing Bindings Have verbose=null

Check that pre-migration bindings default to null (treated as verbose=true).

```bash
curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '[.[] | {bindingId, projectId, verbose}] | .[0:3]'
```

**Expected:**
```json
[
  { "bindingId": "...", "projectId": "...", "verbose": null },
  ...
]
```

**Validate:** Existing bindings should have `verbose: null` (not `true` or `false`).

---

## Test 2: Create Binding with verbose=false via API

Create a new binding with verbose explicitly set to false.

```bash
# Generate unique guild/channel IDs for test binding
TEST_GUILD="test-guild-$SMOKE_ID"
TEST_CHANNEL_QUIET="test-quiet-$SMOKE_ID"

curl -s -X POST "$BASE/admin/bindings" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": {
      \"gatewayId\": \"discord-main\",
      \"projectId\": \"$PROJECT\",
      \"conversation\": {
        \"kind\": \"discord\",
        \"workspaceId\": \"$TEST_GUILD\",
        \"channelId\": \"$TEST_CHANNEL_QUIET\"
      },
      \"verbose\": false
    }
  }" | jq '{bindingId, projectId, verbose}'
```

**Expected:**
```json
{
  "bindingId": "<uuid>",
  "projectId": "rex-throne",
  "verbose": false
}
```

**Capture:**
```bash
BINDING_QUIET=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.conversation.channelId == "test-quiet-'"$SMOKE_ID"'") | .bindingId')
echo "BINDING_QUIET=$BINDING_QUIET"
```

---

## Test 3: Verify verbose=false Binding Roundtrips

Fetch the binding and confirm verbose=false persisted.

```bash
curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '.[] | select(.bindingId == "'"$BINDING_QUIET"'") | {bindingId, verbose}'
```

**Expected:**
```json
{
  "bindingId": "<BINDING_QUIET>",
  "verbose": false
}
```

---

## Test 4: Create Binding with verbose=true (Explicit)

Create a binding with verbose explicitly set to true.

```bash
TEST_CHANNEL_VERBOSE="test-verbose-$SMOKE_ID"

curl -s -X POST "$BASE/admin/bindings" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": {
      \"gatewayId\": \"discord-main\",
      \"projectId\": \"$PROJECT\",
      \"conversation\": {
        \"kind\": \"discord\",
        \"workspaceId\": \"$TEST_GUILD\",
        \"channelId\": \"$TEST_CHANNEL_VERBOSE\"
      },
      \"verbose\": true
    }
  }" | jq '{bindingId, projectId, verbose}'
```

**Expected:**
```json
{
  "bindingId": "<uuid>",
  "projectId": "rex-throne",
  "verbose": true
}
```

**Capture:**
```bash
BINDING_VERBOSE=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.conversation.channelId == "test-verbose-'"$SMOKE_ID"'") | .bindingId')
echo "BINDING_VERBOSE=$BINDING_VERBOSE"
```

---

## Test 5: Create Binding with verbose Omitted (Default)

Create a binding without specifying verbose (should default to null/true behavior).

```bash
TEST_CHANNEL_DEFAULT="test-default-$SMOKE_ID"

curl -s -X POST "$BASE/admin/bindings" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": {
      \"gatewayId\": \"discord-main\",
      \"projectId\": \"$PROJECT\",
      \"conversation\": {
        \"kind\": \"discord\",
        \"workspaceId\": \"$TEST_GUILD\",
        \"channelId\": \"$TEST_CHANNEL_DEFAULT\"
      }
    }
  }" | jq '{bindingId, projectId, verbose}'
```

**Expected:**
```json
{
  "bindingId": "<uuid>",
  "projectId": "rex-throne",
  "verbose": null
}
```

**Capture:**
```bash
BINDING_DEFAULT=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.conversation.channelId == "test-default-'"$SMOKE_ID"'") | .bindingId')
echo "BINDING_DEFAULT=$BINDING_DEFAULT"
```

---

## Test 6: Verify All Three Bindings Exist

Confirm all test bindings were created with correct verbose values.

```bash
curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '[.[] | select(.conversation.workspaceId == "test-guild-'"$SMOKE_ID"'") | {channelId: .conversation.channelId, verbose}]'
```

**Expected:**
```json
[
  { "channelId": "test-quiet-<SMOKE_ID>", "verbose": false },
  { "channelId": "test-verbose-<SMOKE_ID>", "verbose": true },
  { "channelId": "test-default-<SMOKE_ID>", "verbose": null }
]
```

---

## Test 7: Send Message on Real verbose=true Binding

Send a message that will trigger tool usage to verify verbose rendering.

```bash
./scripts/virtu-send.sh --channel "$CHANNEL_PRIMARY" "SMOKE:$SMOKE_ID:VERBOSE - What files are in the current directory? List them briefly."
```

**Expected:** Message appears in Discord with:
- Processing indicator / status line
- Tool call blocks (Read, Glob, etc.)
- Final response text

Wait for completion:
```bash
sleep 20
```

**Capture run:**
```bash
RUN_VERBOSE=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("'"$SMOKE_ID"':VERBOSE")) | .runId')
echo "RUN_VERBOSE=$RUN_VERBOSE"
```

---

## Test 8: Verify Verbose Run Details

Check the run completed and has tool usage.

```bash
curl -s "$BASE/admin/runs/$RUN_VERBOSE" -H "$TOKEN" | \
  jq '{status, hasResponse: (.response != null), toolCallCount: ([.response.content[]? | select(.type == "tool_use")] | length)}'
```

**Expected:**
```json
{
  "status": "completed",
  "hasResponse": true,
  "toolCallCount": <1 or more>
}
```

**Note:** The toolCallCount confirms the run used tools. In verbose mode, these tool blocks would be rendered in Discord.

---

## Test 9: Isolation Test Setup - Create verbose=false Binding on Secondary Channel

For the key isolation test, we need two real Discord channels bound to the same project with different verbose settings.

**Option A: Use existing project with two channels**
```bash
# If PROJECT has a secondary channel, create a verbose=false binding
curl -s -X POST "$BASE/admin/bindings" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": {
      \"gatewayId\": \"discord-main\",
      \"projectId\": \"$PROJECT\",
      \"conversation\": {
        \"kind\": \"discord\",
        \"workspaceId\": \"1450243706681737246\",
        \"channelId\": \"$CHANNEL_SECONDARY\"
      },
      \"verbose\": false
    }
  }" | jq '{bindingId, verbose}'
```

**Option B: Document for manual verification**
If a secondary real channel isn't available, skip to Test 12 and note:
> Isolation test requires two Discord channels bound to the same project.
> Configure manually or verify via unit tests.

**Capture (if created):**
```bash
BINDING_ISOLATION=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.conversation.channelId == "'"$CHANNEL_SECONDARY"'" and .verbose == false) | .bindingId')
echo "BINDING_ISOLATION=$BINDING_ISOLATION"
```

---

## Test 10: Send Message on verbose=false Channel

Send a message that triggers tool usage to the verbose=false channel.

```bash
./scripts/virtu-send.sh --channel "$CHANNEL_SECONDARY" "SMOKE:$SMOKE_ID:QUIET - List the files in this directory briefly."
```

Wait for completion:
```bash
sleep 20
```

**Expected in Discord:**
- NO processing indicator
- NO tool call blocks
- ONLY final response text

**Capture run:**
```bash
RUN_QUIET=$(curl -s "$BASE/admin/runs?projectId=$PROJECT_SECONDARY&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("'"$SMOKE_ID"':QUIET")) | .runId')
echo "RUN_QUIET=$RUN_QUIET"
```

---

## Test 11: Verify Both Runs Completed

Confirm both runs (verbose and quiet) completed successfully.

```bash
echo "Verbose run:"
curl -s "$BASE/admin/runs/$RUN_VERBOSE" -H "$TOKEN" | jq '{runId, status}'

echo "Quiet run:"
curl -s "$BASE/admin/runs/$RUN_QUIET" -H "$TOKEN" | jq '{runId, status}'
```

**Expected:** Both show `"status": "completed"`

---

## Test 12: Visual Verification (Manual)

**This step requires manual Discord inspection.**

Open Discord and compare the two test messages:

| Channel | Expected Rendering |
|---------|-------------------|
| #rex (verbose=true) | Shows tool calls, progress indicators, full verbose output |
| #agent-spaces (verbose=false) | Shows ONLY final text response, no tool blocks |

**Checklist:**
- [ ] Verbose channel shows tool use blocks
- [ ] Quiet channel shows only final text
- [ ] Both responses contain the actual answer
- [ ] No rendering errors in either channel

---

## Test 13: Update Existing Binding verbose Flag via Re-POST

The bindings API has no PATCH endpoint. To update verbose, re-POST with the same
gatewayId + conversation (the upsert deduplicates by conversation key).

```bash
# Re-create the default binding with verbose=false
curl -s -X POST "$BASE/admin/bindings" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": {
      \"gatewayId\": \"discord-main\",
      \"projectId\": \"$PROJECT\",
      \"conversation\": {
        \"kind\": \"discord\",
        \"workspaceId\": \"$TEST_GUILD\",
        \"channelId\": \"$TEST_CHANNEL_DEFAULT\"
      },
      \"verbose\": false
    }
  }" | jq '{bindingId, verbose}'
```

**Expected:**
```json
{
  "bindingId": "<new-uuid>",
  "verbose": false
}
```

**Verify roundtrip** (old binding replaced, new one has verbose=false):
```bash
# Update BINDING_DEFAULT to the new ID
BINDING_DEFAULT=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.conversation.channelId == "test-default-'"$SMOKE_ID"'") | .bindingId')
echo "BINDING_DEFAULT=$BINDING_DEFAULT"

curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '.[] | select(.bindingId == "'"$BINDING_DEFAULT"'") | {bindingId, verbose}'
```

---

## Test 14: Check Gateway Logs for Errors

Verify no errors during the tests.

```bash
tail -100 ~/praesidium/var/logs/control-plane/cp.log | grep -i "error" | grep -v "expected" | tail -5
```

**Expected:** No unexpected errors related to binding verbose handling.

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Existing Bindings | Have `verbose: null` |
| Create verbose=false | Binding created, roundtrips correctly |
| Create verbose=true | Binding created, roundtrips correctly |
| Create verbose omitted | Binding has `verbose: null` |
| Verbose Run | Completes with tool usage |
| Quiet Binding | Can be created on real channel |
| Quiet Run | Completes successfully |
| Visual Verification | Verbose shows tools, quiet shows only text |
| Update Binding | verbose flag can be changed via PATCH |
| No Errors | Gateway logs clean |

---

## Cleanup

Remove test bindings created during the smoke test:

```bash
# Delete synthetic test bindings
curl -s -X DELETE "$BASE/admin/bindings/$BINDING_QUIET" -H "$TOKEN"
curl -s -X DELETE "$BASE/admin/bindings/$BINDING_VERBOSE" -H "$TOKEN"
curl -s -X DELETE "$BASE/admin/bindings/$BINDING_DEFAULT" -H "$TOKEN"

# If isolation binding was created on real channel, restore original binding:
# curl -s -X DELETE "$BASE/admin/bindings/$BINDING_ISOLATION" -H "$TOKEN"

echo "Test bindings cleaned up"
```

**Verify cleanup:**
```bash
curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '[.[] | select(.conversation.workspaceId == "test-guild-'"$SMOKE_ID"'")] | length'
```

**Expected:** `0`

---

## Troubleshooting

### Binding creation fails with "CHECK constraint failed"

The verbose column migration may not be applied:
```bash
sqlite3 ~/praesidium/var/db/control-plane.db "PRAGMA table_info(bindings);"
```

If `verbose` column is missing, restart CP to apply migrations:
```bash
stackctl restart dev
```

### Verbose=false binding still shows tool blocks

1. Check binding verbose value is actually false:
   ```bash
   curl -s "$BASE/admin/bindings/$BINDING_QUIET" -H "$TOKEN" | jq '.verbose'
   ```

2. Check gateway received updated bindings:
   ```bash
   # Look for binding push in logs
   tail -50 ~/praesidium/var/logs/control-plane/cp.log | grep -i "binding"
   ```

3. Restart gateway to force binding refresh:
   ```bash
   just stop-gateway && just start-gateway
   ```

### Run created but verbose not respected

1. Verify verbose was resolved at input time:
   ```bash
   tail -100 ~/praesidium/var/logs/control-plane/cp.log | grep "$RUN_QUIET" | grep -i verbose
   ```

2. Check the render callback is checking verbose:
   - Review `packages/gateway-discord/src/app.ts` render logic

### Message sent but no run created

See Discord Gateway Smoke Test troubleshooting section for general gateway issues.

### Cannot verify visual output

If Discord access is not available:
1. Check run response content structure in API
2. Verify gateway logs show different render paths for verbose vs non-verbose
3. Add temporary logging to confirm render code paths

---

## Appendix: CLI Usage

The CLI supports `--no-verbose` flag for binding creation:

```bash
# Create verbose=false binding via CLI
ateam bind discord 123 456 rex-throne --no-verbose

# Create verbose=true binding (default)
ateam bind discord 123 789 rex-throne
```

**Note:** CLI smoke testing should be covered separately or added as Test 15+.

---

## Appendix: Database Schema

The `bindings` table verbose column:

```sql
-- Migration 032-binding-verbose.ts
ALTER TABLE bindings ADD COLUMN verbose INTEGER;
-- NULL = default (verbose=true behavior)
-- 0 = verbose=false
-- 1 = verbose=true (explicit)
```

Query to inspect:
```bash
sqlite3 ~/praesidium/var/db/control-plane.db "SELECT binding_id, project_id, verbose FROM bindings LIMIT 5;"
```

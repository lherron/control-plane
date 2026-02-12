# Discord Gateway Smoke Test Runbook

Validates end-to-end Discord gateway functionality: message receipt, run execution, response rendering, and thread handling.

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

4. **Verify virtu bot token is available:**
   ```bash
   consul kv get cfg/dev/_global/discord/virtu_bot_token > /dev/null && echo "OK"
   ```

## Variables

```bash
# Core variables
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"

# Real project with Discord binding and sessionBackend configured
PROJECT="rex-throne"
CHANNEL_ID="1450244145217015961"  # #rex channel bound to rex-throne

# Test identifier for filtering and verification
SMOKE_ID="discord-smoke-$(date +%s)"
echo "SMOKE_ID=$SMOKE_ID"
```

## Important Notes

- **Uses real project bindings:** This runbook tests against `rex-throne` which is bound to the `#rex` Discord channel.
- **Messages appear in Discord:** All test messages will be visible in the real Discord channel.
- **Uses virtu bot:** The `virtu-send.sh` script sends messages as a test bot that the gateway recognizes.
- **Session continuity:** Messages in the same channel continue the existing session unless a new thread is created.

---

## Test 1: Verify Discord Binding Exists

Confirm the project has an active Discord binding.

```bash
curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq '.[] | select(.projectId == "rex-throne") | {bindingId, projectId, channelId: .conversation.channelId}'
```

**Expected:**
```json
{
  "bindingId": "<uuid>",
  "projectId": "rex-throne",
  "channelId": "1450244145217015961"
}
```

**Capture:**
```bash
BINDING_ID=$(curl -s "$BASE/admin/bindings" -H "$TOKEN" | \
  jq -r '.[] | select(.projectId == "rex-throne") | .bindingId')
echo "BINDING_ID=$BINDING_ID"
```

---

## Test 2: Verify Project Session Backend

Confirm the project has a session backend configured (required for run execution).

```bash
curl -s "$BASE/admin/projects/$PROJECT" -H "$TOKEN" | jq '{projectId, sessionBackend}'
```

**Expected:**
```json
{
  "projectId": "rex-throne",
  "sessionBackend": {
    "kind": "asp",
    "harness": "agent-sdk",
    "model": "...",
    "aspTarget": "..."
  }
}
```

**Validate:**
- `sessionBackend` is not null
- `sessionBackend.kind` is `"asp"` or `"codex"`

---

## Test 3: Check Existing Runs (Baseline)

Record existing run count to verify new runs are created.

```bash
BASELINE_COUNT=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=100" -H "$TOKEN" | jq '.runs | length')
echo "BASELINE_COUNT=$BASELINE_COUNT"
```

---

## Test 4: Send Message via Discord (Simple Query)

Send a message to Discord and verify it triggers a run.

```bash
./scripts/virtu-send.sh --channel "$CHANNEL_ID" "SMOKE:$SMOKE_ID - What time is it right now? Answer briefly."
```

**Expected:** Message appears in Discord channel with processing placeholder.

Wait for the run to complete (10-30 seconds):
```bash
sleep 15
```

---

## Test 5: Verify Run Created

Confirm a new run was created for the message.

```bash
curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq '.runs[] | select(.inputPreview | contains("'"$SMOKE_ID"'")) | {runId, status, inputPreview}'
```

**Expected:**
```json
{
  "runId": "<uuid>",
  "status": "completed",
  "inputPreview": "SMOKE:<smoke_id> - What time is it..."
}
```

**Capture:**
```bash
RUN_ID=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("'"$SMOKE_ID"'")) | .runId')
echo "RUN_ID=$RUN_ID"
```

---

## Test 6: Verify Run Completed Successfully

Check that the run has a response.

```bash
curl -s "$BASE/admin/runs/$RUN_ID" -H "$TOKEN" | jq '{status, response: (.response.content | length)}'
```

**Expected:**
```json
{
  "status": "completed",
  "response": <non-zero number>
}
```

**Validate:**
- Status is `"completed"` (not `"failed"`)
- Response content length > 0

---

## Test 7: Verify Session Association

Confirm the run is associated with a session.

```bash
SESSION_ID=$(curl -s "$BASE/admin/runs/$RUN_ID" -H "$TOKEN" | jq -r '.sessionId')
echo "SESSION_ID=$SESSION_ID"

curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq '{sessionId, projectId, status, backendKind}'
```

**Expected:**
```json
{
  "sessionId": "<uuid>",
  "projectId": "rex-throne",
  "status": "active",
  "backendKind": "asp"
}
```

---

## Test 8: Send Follow-up Message (Session Continuity)

Send another message to verify session continuity.

```bash
./scripts/virtu-send.sh --channel "$CHANNEL_ID" "SMOKE:$SMOKE_ID - What was my previous question about?"
```

Wait for completion:
```bash
sleep 15
```

---

## Test 9: Verify Session Continuity

Check that the follow-up message used the same session.

```bash
curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq '.runs[] | select(.inputPreview | contains("previous question")) | {runId, sessionId}'
```

**Capture:**
```bash
FOLLOWUP_RUN_ID=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("previous question")) | .runId')
FOLLOWUP_SESSION_ID=$(curl -s "$BASE/admin/runs/$FOLLOWUP_RUN_ID" -H "$TOKEN" | jq -r '.sessionId')
echo "FOLLOWUP_SESSION_ID=$FOLLOWUP_SESSION_ID"
```

**Validate:**
```bash
[ "$SESSION_ID" = "$FOLLOWUP_SESSION_ID" ] && echo "Session continuity: PASS" || echo "Session continuity: FAIL"
```

---

## Test 10: Create Thread and Send Message

Create a new Discord thread and send a message to test thread binding.

```bash
THREAD_NAME="Smoke Test $SMOKE_ID"
THREAD_RESULT=$(./scripts/virtu-thread.sh --channel "$CHANNEL_ID" --name "$THREAD_NAME" --message "SMOKE:$SMOKE_ID:THREAD - Hello from a thread! What's 2+2?")
echo "$THREAD_RESULT"
```

**Capture:**
```bash
THREAD_ID=$(echo "$THREAD_RESULT" | jq -r '.data.id // empty')
echo "THREAD_ID=$THREAD_ID"
```

Wait for the run:
```bash
sleep 15
```

---

## Test 11: Verify Thread Run Created

Confirm the thread message triggered a run.

```bash
curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq '.runs[] | select(.inputPreview | contains("THREAD")) | {runId, status, inputPreview}'
```

**Expected:**
```json
{
  "runId": "<uuid>",
  "status": "completed",
  "inputPreview": "SMOKE:...:THREAD - Hello from a thread!..."
}
```

**Capture:**
```bash
THREAD_RUN_ID=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("THREAD")) | .runId')
THREAD_SESSION_ID=$(curl -s "$BASE/admin/runs/$THREAD_RUN_ID" -H "$TOKEN" | jq -r '.sessionId')
echo "THREAD_SESSION_ID=$THREAD_SESSION_ID"
```

---

## Test 12: Verify Thread Creates New Session

Threads should create separate sessions from channel messages.

```bash
if [ "$SESSION_ID" != "$THREAD_SESSION_ID" ]; then
  echo "Thread session isolation: PASS (different sessions)"
else
  echo "Thread session isolation: UNCERTAIN (same session - may be expected)"
fi
```

**Note:** Session isolation for threads depends on gateway configuration. The key validation is that the thread message created a run successfully.

---

## Test 13: Send Message in Thread (Thread Continuity)

Send a follow-up message in the thread.

```bash
./scripts/virtu-send.sh --channel "$THREAD_ID" "SMOKE:$SMOKE_ID:THREAD2 - What did I ask you about math?"
```

Wait for completion:
```bash
sleep 15
```

---

## Test 14: Verify Thread Continuity

Confirm thread messages continue the same session.

```bash
THREAD2_RUN_ID=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=5" -H "$TOKEN" | \
  jq -r '.runs[] | select(.inputPreview | contains("THREAD2")) | .runId')
THREAD2_SESSION_ID=$(curl -s "$BASE/admin/runs/$THREAD2_RUN_ID" -H "$TOKEN" | jq -r '.sessionId')
echo "THREAD2_SESSION_ID=$THREAD2_SESSION_ID"

[ "$THREAD_SESSION_ID" = "$THREAD2_SESSION_ID" ] && echo "Thread continuity: PASS" || echo "Thread continuity: FAIL"
```

---

## Test 15: Verify Run Count Increased

Confirm the expected number of new runs were created.

```bash
FINAL_COUNT=$(curl -s "$BASE/admin/runs?projectId=$PROJECT&limit=100" -H "$TOKEN" | jq '.runs | length')
NEW_RUNS=$((FINAL_COUNT - BASELINE_COUNT))
echo "New runs created: $NEW_RUNS"

[ "$NEW_RUNS" -ge 4 ] && echo "Run count: PASS (expected 4+)" || echo "Run count: FAIL"
```

---

## Test 16: Check Gateway Logs for Errors

Verify no errors in gateway logs during the test.

```bash
tail -100 ~/praesidium/var/logs/control-plane/cp.log | grep -i "gateway" | grep -i "error" | tail -5
```

**Expected:** No error lines related to gateway operations during the SMOKE_ID time window.

---

## Success Criteria

| Test | Criteria |
|------|----------|
| Binding Exists | Project has active Discord binding |
| Session Backend | Project has non-null sessionBackend |
| Message → Run | Discord message creates CP run |
| Run Completes | Run status is "completed" with response |
| Session Created | Run has valid sessionId |
| Session Continuity | Follow-up messages use same session |
| Thread Creation | Thread message creates run |
| Thread Continuity | Thread messages continue thread session |
| No Errors | Gateway logs show no errors |

---

## Cleanup

The test creates:
- Messages in Discord (visible in #rex channel)
- Thread in Discord (named "Smoke Test <SMOKE_ID>")
- Runs in CP database (persist, no cleanup needed)
- Session(s) in CP database (persist, no cleanup needed)

**Manual cleanup (optional):**
- Delete the test thread from Discord manually if desired
- Runs and sessions can be archived via CP API if needed

---

## Troubleshooting

### Message sent but no run created

1. Check gateway is connected:
   ```bash
   tmux attach -t stack-dev-rex-gateway
   ```

2. Check gateway logs:
   ```bash
   tail -50 ~/praesidium/var/logs/control-plane/cp.log | grep -i gateway
   ```

3. Verify binding is pushed to gateway:
   ```bash
   curl -s "$BASE/admin/bindings" -H "$TOKEN" | jq 'length'
   ```

### Run created but status is "failed"

1. Check run error:
   ```bash
   curl -s "$BASE/admin/runs/$RUN_ID" -H "$TOKEN" | jq '.error'
   ```

2. Check CP logs:
   ```bash
   tail -100 ~/praesidium/var/logs/control-plane/cp.log | grep "$RUN_ID"
   ```

3. Common causes:
   - ASP target not installed
   - Session backend misconfigured
   - Model API error

### Thread message not creating run

1. Verify thread ID is valid:
   ```bash
   echo "THREAD_ID=$THREAD_ID"
   ```

2. Check if thread inherits channel binding (expected behavior)

3. Verify virtu-send to thread is working:
   ```bash
   ./scripts/virtu-send.sh --channel "$THREAD_ID" "test"
   ```

### "virtu_bot_token not found" error

1. Check Consul is running:
   ```bash
   consul members
   ```

2. Verify token exists:
   ```bash
   consul kv get cfg/dev/_global/discord/virtu_bot_token
   ```

3. Set token if missing:
   ```bash
   consul kv put cfg/dev/_global/discord/virtu_bot_token "<token>"
   ```

### Gateway not receiving messages

1. Check Discord bot is online in Discord server

2. Verify master bot token is configured:
   ```bash
   consul kv get cfg/dev/_global/discord/master_token > /dev/null && echo "Master token OK"
   ```

3. Restart gateway:
   ```bash
   stackctl restart dev
   # or
   just start-gateway
   ```

---

## Appendix: Discord Channel IDs

| Channel | ID | Bound Project |
|---------|-----|---------------|
| #rex | 1450244145217015961 | rex-throne |
| #agent-spaces | 1455324822623092856 | agent-spaces |
| #wrkq | 1455306666596765778 | wrkq |

To test with a different project, update `PROJECT` and `CHANNEL_ID` variables.

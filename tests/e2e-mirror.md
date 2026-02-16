# E2E Mirror Test

## Purpose

This end-to-end test validates the Discord message mirroring functionality in the AgentchatBridge, specifically testing:

1. **Inbound Mirroring**: Discord user messages → Agentchat broadcasts
2. **Outbound Mirroring**: Agent responses → Agentchat broadcasts

## What It Tests

### Inbound Mirroring (`mirrorInbound`)
- Creates a message from `human:discord:{userId}` identity
- Broadcasts to all active agents in the project channel
- Uses `triggerTurn=false` (informational only, doesn't trigger agent turns)
- Includes metadata: `source=discord`, `discordChannelId`
- Creates delivery records for all active agents

### Outbound Mirroring (`mirrorOutbound`)
- Creates a message from the agent's identity (roster memberId)
- Broadcasts to other active agents (excludes sender)
- Uses `triggerTurn=false` (informational only)
- Includes metadata: `source=discord`, `runId`, `sessionId`
- Creates delivery records for active agents except sender

### End-to-End Flow
1. Sets up test project with bindings
2. Creates test agents (normally done via roster sync)
3. Mirrors inbound Discord message
4. Validates message creation, metadata, and agent visibility
5. Mirrors outbound agent response
6. Validates sender exclusion and proper metadata
7. Tests multiple message sequences

## Prerequisites

- Control plane must be running on `http://127.0.0.1:18420` (or set `CP_URL`)
- SQLite database with agentchat tables initialized
- Valid authentication token (default: `dev`)

## Usage

### Via Justfile (Recommended)
```bash
# Start control plane first
just start-cp

# Run the test
just test-e2e-mirror
```

### Direct Execution
```bash
# With default CP URL
npx tsx tests/e2e-mirror.ts

# With custom CP URL
CP_URL=http://localhost:18420 npx tsx tests/e2e-mirror.ts
```

## Test Structure

The test follows this sequence:

1. **Health Check**: Verify control plane is running
2. **Setup**:
   - Register test project
   - Create Discord binding
   - Create test agents (agent-1, agent-2)
3. **Agent Validation**: Verify agents were created with correct properties
4. **Inbound Test**:
   - Mirror Discord message "Hello from Discord!"
   - Validate message structure and metadata
5. **Outbound Test**:
   - Mirror agent response "Agent response here"
   - Validate sender exclusion and metadata
6. **Multiple Messages**: Test a conversation flow
7. **Cleanup**: Remove test project and bindings

## Expected Output

```
=== E2E Mirror Test ===

Control Plane: http://127.0.0.1:18420
Project:       e2e-mirror-test-{uuid}
Gateway:       e2e-gateway-{uuid}
Channel:       999888777

Step 1: Checking control plane health...
✓ Control plane is healthy

Step 2: Setting up test project...
✓ Registered project: e2e-mirror-test-{uuid}
✓ Created binding for channel 999888777
✓ Created test agents: agent-1, agent-2

Step 3: Validating agent rows...
✓ Agents validated successfully

Step 4: Testing inbound message mirroring...
✓ Mirrored inbound Discord message: "Hello from Discord!"
✓ Inbound message validated successfully

Step 5: Testing outbound message mirroring...
✓ Mirrored outbound agent message: "Agent response here"
✓ Outbound message validated successfully

Step 6: Testing multiple message flow...
✓ Mirrored inbound Discord message: "What is the weather?"
✓ Mirrored outbound agent message: "The weather is sunny!"

=== E2E Mirror Test PASSED ===

✅ All tests passed!
- Inbound mirroring: Discord → Agentchat ✓
- Outbound mirroring: Agent → Agentchat ✓
- Message metadata: triggerTurn, source, runId ✓
- Deliveries: created for all active agents ✓
- Agent sync: roster → agentchat agents ✓

✓ Cleaned up test data
```

## Debug Endpoints Used

The test uses these debug endpoints added for testing:

- `POST /debug/mirror-inbound` - Mirror inbound Discord message
- `POST /debug/mirror-outbound` - Mirror outbound agent message
- `POST /debug/create-test-agent` - Create test agent (bypasses roster sync)

## Validation

The test validates:

### Message Structure
- `fromAgent`: Correct identity (`human:discord:{userId}` or `agentId`)
- `toAgent`: `null` (broadcast)
- `kind`: `'chat'`
- `content`: Exact match
- `channel`: `project:{projectId}`

### Metadata
- Inbound: `triggerTurn=false`, `source='discord'`, `discordChannelId`
- Outbound: `triggerTurn=false`, `source='discord'`, `runId`, `sessionId`

### Agent State
- Agents exist in database
- `active=1` for active agents
- `transport='control-plane-session'`
- `channel='project:{projectId}'`

### Delivery Behavior
- Inbound: Delivered to all active agents
- Outbound: Delivered to all active agents except sender

## Cleanup

The test automatically cleans up all test data:
- Removes bindings
- Removes project
- Agents and messages are removed via cascade delete

## Troubleshooting

### "Control plane not healthy"
- Ensure control plane is running: `just start-cp`
- Check port availability: `lsof -i :18420`

### "Failed to register project"
- Project ID may already exist (UUID collision)
- Check database state: `just status`

### "Failed to fetch messages/agents"
- Verify admin endpoints are accessible
- Check authentication token is correct
- Review control plane logs: `just logs`

### Agent validation fails
- Ensure agentchat tables exist in SQLite
- Check migrations: `just db status`
- Review agent creation logic in debug router

## Related Files

- Implementation: `packages/control-plane/src/agentchat/bridge.ts`
- Unit tests: `packages/control-plane/src/agentchat/bridge.test.ts`
- Debug router: `packages/control-plane/src/debug-router.ts`
- Admin endpoints: `packages/control-plane/src/admin-router/agentchat.ts`
- Spec: `docs/specs-archive/agentchat-cp-integration.md`

## Task ID

This test was created for task **T-1771263128** - "Mirror e2e test — checking inbound + outbound mirroring"

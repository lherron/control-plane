#!/usr/bin/env npx tsx
/**
 * Full E2E test: Stop Hook → Control Plane → Discord
 *
 * Tests the complete flow from Claude Code hook to Discord:
 * 1. Injects a test run via debug endpoint (simulates user message)
 * 2. Sends a Stop hook with test transcript (simulates Claude finishing)
 * 3. Control plane extracts response and sends render to gateway
 * 4. Gateway renders chunks and sends to Discord
 *
 * Prerequisites:
 * - Control plane running (just start-cp or REX_CP_URL)
 * - Discord gateway connected (just start-gateway)
 * - Gateway ID and channel ID (from just bindings)
 *
 * Usage:
 *   npx tsx tests/e2e-discord-full.ts <gateway-id> <channel-id> [transcript]
 *   just test-e2e-discord <gateway-id> <channel-id>
 *
 * Environment:
 *   REX_CP_URL    - Control plane URL (default: http://127.0.0.1:7420)
 *   REX_TOKEN     - Auth token (default: dev)
 */
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const CP_URL = process.env.REX_CP_URL || 'http://127.0.0.1:7420';
const TOKEN = process.env.REX_TOKEN || 'dev';
const GATEWAY_ID = process.argv[2];
const CHANNEL_ID = process.argv[3];
const TRANSCRIPT_PATH = process.argv[4] || join(__dirname, 'fixtures', 'transcript-with-code.jsonl');
const PROJECT_ID = 'rex-rearch';
if (!GATEWAY_ID || !CHANNEL_ID) {
    console.error('Usage: npx tsx tests/e2e-discord-full.ts <gateway-id> <channel-id> [transcript]');
    console.error('');
    console.error('Find gateway-id and channel-id with: just bindings');
    process.exit(1);
}
async function main() {
    console.log('=== Full E2E Discord Test (Stop Hook Flow) ===\n');
    console.log(`Control Plane: ${CP_URL}`);
    console.log(`Gateway:       ${GATEWAY_ID}`);
    console.log(`Channel:       ${CHANNEL_ID}`);
    console.log(`Transcript:    ${TRANSCRIPT_PATH}`);
    console.log(`Project:       ${PROJECT_ID}`);
    console.log('');
    // Step 1: Verify control plane is running
    console.log('Step 1: Checking control plane health...');
    const healthRes = await fetch(`${CP_URL}/health`);
    if (!healthRes.ok) {
        throw new Error(`Control plane not healthy: ${healthRes.status}`);
    }
    console.log('  ✓ Control plane is healthy\n');
    // Step 2: Inject a test run (simulates a user sending a message)
    console.log('Step 2: Injecting test run...');
    const injectRes = await fetch(`${CP_URL}/debug/inject-run`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': TOKEN,
        },
        body: JSON.stringify({
            projectId: PROJECT_ID,
            gatewayId: GATEWAY_ID,
            channelId: CHANNEL_ID,
            content: 'E2E test: Show me code splitting',
        }),
    });
    if (!injectRes.ok) {
        const text = await injectRes.text();
        throw new Error(`Failed to inject run: ${injectRes.status} ${text}`);
    }
    const injectData = (await injectRes.json());
    console.log(`  ✓ Injected run: ${injectData.runId}\n`);
    // Give the run a moment to start
    await new Promise((r) => setTimeout(r, 500));
    // Step 3: Send Stop hook with test transcript (simulates Claude finishing)
    console.log('Step 3: Sending Stop hook...');
    const hookRes = await fetch(`${CP_URL}/hooks/event`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': TOKEN,
        },
        body: JSON.stringify({
            hook: {
                hook_event_name: 'Stop',
                session_id: `e2e-test-${Date.now()}`,
                cwd: REPO_ROOT,
                transcript_path: TRANSCRIPT_PATH,
            },
            meta: {
                hookRunId: randomUUID(),
                pid: process.pid,
                ts: Date.now(),
            },
        }),
    });
    if (!hookRes.ok) {
        const text = await hookRes.text();
        throw new Error(`Failed to send Stop hook: ${hookRes.status} ${text}`);
    }
    console.log('  ✓ Stop hook sent\n');
    // Step 4: Wait and check status
    console.log('Step 4: Waiting for render to complete...');
    await new Promise((r) => setTimeout(r, 2000));
    const statusRes = await fetch(`${CP_URL}/admin/status`, {
        headers: { 'x-rex-token': TOKEN },
    });
    const status = (await statusRes.json());
    const projectStatus = status.projects?.find((p) => p.projectId === PROJECT_ID);
    if (projectStatus?.activeRun) {
        console.log(`  ⚠ Run still active (may not have completed): ${projectStatus.activeRun.runId}\n`);
    }
    else {
        console.log('  ✓ Run completed (no active run)\n');
    }
    console.log('=== E2E Test Complete ===');
    console.log('\nCheck your Discord channel for the rendered messages!');
    console.log('Expected: Multiple messages with properly formatted code blocks.');
    console.log('The code blocks should have syntax highlighting and escaped inner backticks.');
}
main().catch((err) => {
    console.error('\n=== E2E Test FAILED ===');
    console.error(err);
    process.exit(1);
});
//# sourceMappingURL=e2e-discord-full.js.map
#!/usr/bin/env npx tsx
/**
 * End-to-end test for the render pipeline:
 * Hook capture → Control Plane → Discord Gateway
 *
 * This test:
 * 1. Starts a control plane (or uses existing)
 * 2. Connects a mock gateway via WebSocket
 * 3. Registers a test project & binding
 * 4. Simulates a user message to create a run
 * 5. Sends a Stop hook with a test transcript
 * 6. Captures and validates the rendered output
 *
 * Usage:
 *   npx tsx tests/e2e-render.ts                    # Start fresh control plane
 *   REX_CP_URL=http://localhost:7420 npx tsx tests/e2e-render.ts  # Use existing
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { renderFrameToDiscordContent, splitIntoChunks, } from '../packages/gateway-discord/dist/render.js';
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
// Test configuration
const TEST_TOKEN = process.env.REX_TOKEN || 'test-token-e2e';
const TEST_PROJECT_ID = 'e2e-test-project';
const TEST_GATEWAY_ID = `e2e-gateway-${randomUUID().slice(0, 8)}`;
const TEST_CHANNEL_ID = '123456789';
class MockGateway {
    url;
    token;
    gatewayId;
    ws = null;
    renders = [];
    connected = false;
    runId = null;
    constructor(url, token, gatewayId) {
        this.url = url;
        this.token = token;
        this.gatewayId = gatewayId;
    }
    async connect() {
        return new Promise((resolve, reject) => {
            const wsUrl = `${this.url.replace(/^http/, 'ws')}/ws`;
            console.log(`[mock-gateway] Connecting to ${wsUrl}`);
            this.ws = new WebSocket(wsUrl);
            const timeout = setTimeout(() => reject(new Error('Connection timeout')), 5000);
            this.ws.on('open', () => {
                console.log('[mock-gateway] WebSocket open, sending hello');
                // Send hello
                this.send('gateway.hello', {
                    gatewayId: this.gatewayId,
                    kind: 'discord',
                    capabilities: {
                        supportsEdits: true,
                        supportsButtons: true,
                        supportsReactions: false,
                        maxMessageChars: 2000,
                    },
                    authToken: this.token,
                });
            });
            this.ws.on('message', (data) => {
                const env = JSON.parse(data.toString());
                console.log(`[mock-gateway] Received: ${env.type}`, JSON.stringify(env.payload));
                if (env.type === 'cp.hello') {
                    clearTimeout(timeout);
                    this.connected = true;
                    resolve();
                }
                if (env.type === 'cp.error') {
                    console.error('[mock-gateway] Error from CP:', env.payload);
                }
                if (env.type === 'cp.render') {
                    const payload = env.payload;
                    this.renders.push(payload);
                    this.runId = payload.frame.runId;
                    console.log(`[mock-gateway] Received render: phase=${payload.frame.phase}`);
                }
            });
            this.ws.on('error', (err) => {
                console.error('[mock-gateway] WebSocket error:', err);
                clearTimeout(timeout);
                reject(err);
            });
            this.ws.on('close', (code, reason) => {
                console.log(`[mock-gateway] WebSocket closed: ${code} ${reason}`);
            });
        });
    }
    send(type, payload) {
        if (!this.ws)
            throw new Error('Not connected');
        this.ws.send(JSON.stringify({
            v: 1,
            id: randomUUID(),
            ts: Date.now(),
            type,
            payload,
        }));
    }
    async sendUserMessage(projectId, content) {
        const messageId = randomUUID().slice(0, 8);
        this.send('gateway.input', {
            input: {
                gatewayId: this.gatewayId,
                conversation: {
                    kind: 'discord',
                    workspaceId: 'test-guild',
                    channelId: TEST_CHANNEL_ID,
                },
                projectId,
                ui: {
                    gatewayId: this.gatewayId,
                    kind: 'message',
                    id: messageId,
                    channelId: TEST_CHANNEL_ID,
                },
                content,
                inputKind: 'message',
                attachments: [],
                receivedAt: Date.now(),
            },
        });
    }
    getLatestRender() {
        return this.renders[this.renders.length - 1];
    }
    getRenders() {
        return this.renders;
    }
    getRunId() {
        return this.runId;
    }
    close() {
        this.ws?.close();
    }
}
async function registerProject(cpUrl, token) {
    const projectDir = join(REPO_ROOT, 'tests', 'fixtures', 'e2e-project');
    if (!existsSync(projectDir)) {
        mkdirSync(projectDir, { recursive: true });
    }
    const res = await fetch(`${cpUrl}/admin/projects`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': token,
        },
        body: JSON.stringify({
            projectId: TEST_PROJECT_ID,
            rootDir: projectDir,
            tmuxSession: `rex-${TEST_PROJECT_ID}`,
        }),
    });
    if (!res.ok && res.status !== 409) {
        throw new Error(`Failed to register project: ${res.status} ${await res.text()}`);
    }
    console.log(`[test] Registered project: ${TEST_PROJECT_ID}`);
}
async function registerBinding(cpUrl, token, gatewayId) {
    const res = await fetch(`${cpUrl}/admin/bindings`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': token,
        },
        body: JSON.stringify({
            binding: {
                projectId: TEST_PROJECT_ID,
                gatewayId,
                conversation: {
                    kind: 'discord',
                    workspaceId: 'test-guild',
                    channelId: TEST_CHANNEL_ID,
                },
            },
        }),
    });
    if (!res.ok && res.status !== 409) {
        throw new Error(`Failed to register binding: ${res.status} ${await res.text()}`);
    }
    console.log(`[test] Registered binding for channel ${TEST_CHANNEL_ID}`);
}
async function sendStopHook(cpUrl, token, transcriptPath) {
    const hookPayload = {
        hook_event_name: 'Stop',
        session_id: `test-session-${Date.now()}`,
        cwd: join(REPO_ROOT, 'tests', 'fixtures', 'e2e-project'),
        transcript_path: transcriptPath,
        stop_hook_active: true,
    };
    const res = await fetch(`${cpUrl}/hooks/event`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': token,
        },
        body: JSON.stringify({
            hook: hookPayload,
            meta: {
                hookRunId: randomUUID(),
                pid: process.pid,
                ts: Date.now(),
            },
        }),
    });
    if (!res.ok) {
        throw new Error(`Failed to send stop hook: ${res.status} ${await res.text()}`);
    }
    console.log('[test] Sent Stop hook');
}
async function waitForRender(gateway, phase, timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const render = gateway.getLatestRender();
        if (render?.frame.phase === phase)
            return render;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timeout waiting for render phase: ${phase}`);
}
function validateDiscordChunks(chunks) {
    const errors = [];
    const MAX_CHARS = 2000;
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        // Check length
        if (chunk.length > MAX_CHARS) {
            errors.push(`Chunk ${i + 1} exceeds ${MAX_CHARS} chars (${chunk.length})`);
        }
        // Check balanced fences
        const fenceCount = (chunk.match(/```/g) || []).length;
        if (fenceCount % 2 !== 0) {
            errors.push(`Chunk ${i + 1} has unbalanced fences (${fenceCount})`);
        }
    }
    return { valid: errors.length === 0, errors };
}
async function startControlPlane() {
    const port = 17420 + Math.floor(Math.random() * 1000);
    const url = `http://127.0.0.1:${port}`;
    const proc = spawn('node', ['packages/control-plane/dist/index.js'], {
        cwd: REPO_ROOT,
        env: {
            ...process.env,
            REX_CP_PORT: String(port),
            REX_TOKEN: TEST_TOKEN,
            REX_STATE_DIR: join(REPO_ROOT, 'tests', 'fixtures', 'e2e-data'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Wait for startup
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            console.log('[test] Control plane startup timeout - resolving anyway');
            resolve(); // Resolve anyway, maybe it's just not printing the expected message
        }, 3000);
        proc.stdout?.on('data', (data) => {
            const line = data.toString();
            console.log('[control-plane:out]', line.trim());
            if (line.includes('listening') || line.includes('ready') || line.includes('started')) {
                clearTimeout(timeout);
                resolve();
            }
        });
        proc.stderr?.on('data', (data) => {
            console.error('[control-plane:err]', data.toString().trim());
        });
        proc.on('error', (err) => {
            clearTimeout(timeout);
            reject(err);
        });
        proc.on('exit', (code) => {
            if (code !== 0) {
                clearTimeout(timeout);
                reject(new Error(`Control plane exited with code ${code}`));
            }
        });
    });
    console.log(`[test] Control plane started on ${url}`);
    return { proc, url };
}
async function main() {
    console.log('=== E2E Render Test ===\n');
    let cpProc = null;
    let cpUrl = process.env.REX_CP_URL;
    let gateway = null;
    try {
        // Start or use existing control plane
        if (!cpUrl) {
            const result = await startControlPlane();
            cpProc = result.proc;
            cpUrl = result.url;
        }
        else {
            console.log(`[test] Using existing control plane at ${cpUrl}`);
        }
        // Give it a moment to be ready
        await new Promise((r) => setTimeout(r, 500));
        // Register project and binding
        await registerProject(cpUrl, TEST_TOKEN);
        // Connect mock gateway
        gateway = new MockGateway(cpUrl, TEST_TOKEN, TEST_GATEWAY_ID);
        await gateway.connect();
        console.log(`[test] Mock gateway connected: ${TEST_GATEWAY_ID}`);
        // Register binding
        await registerBinding(cpUrl, TEST_TOKEN, TEST_GATEWAY_ID);
        // Send a user message to create a run
        await gateway.sendUserMessage(TEST_PROJECT_ID, 'Test message for e2e');
        console.log('[test] Sent user message');
        // Wait for queued render
        await waitForRender(gateway, 'queued', 2000).catch(() => {
            console.log('[test] No queued render (may be expected if session not running)');
        });
        // Now send Stop hook with our test transcript
        const transcriptPath = join(__dirname, 'fixtures', 'transcript-with-code.jsonl');
        await sendStopHook(cpUrl, TEST_TOKEN, transcriptPath);
        // Wait for final render
        const finalRender = await waitForRender(gateway, 'final', 5000);
        console.log('\n[test] Received final render from control plane');
        // Now run through Discord rendering (same as gateway-discord does)
        const MAX_CHARS = 2000;
        const discordContent = renderFrameToDiscordContent(finalRender.frame, MAX_CHARS);
        console.log(`[test] Rendered to Discord content: ${discordContent.length} chars`);
        const discordChunks = splitIntoChunks(discordContent, MAX_CHARS);
        console.log(`[test] Split into ${discordChunks.length} Discord chunks`);
        // Validate the Discord chunks
        const { valid, errors } = validateDiscordChunks(discordChunks);
        if (!valid) {
            console.error('\n=== VALIDATION ERRORS ===');
            for (const err of errors) {
                console.error(`  - ${err}`);
            }
            process.exit(1);
        }
        // Print the Discord chunks
        console.log('\n=== Discord Chunks (as they would be sent) ===');
        for (let i = 0; i < discordChunks.length; i++) {
            console.log(`\n--- Chunk ${i + 1} (${discordChunks[i].length} chars) ---`);
            console.log(discordChunks[i]);
        }
        console.log('\n=== E2E Test PASSED ===');
    }
    catch (error) {
        console.error('\n=== E2E Test FAILED ===');
        console.error(error);
        process.exit(1);
    }
    finally {
        gateway?.close();
        if (cpProc) {
            cpProc.kill();
            console.log('[test] Control plane stopped');
        }
    }
}
main();
//# sourceMappingURL=e2e-render.js.map
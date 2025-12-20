#!/usr/bin/env npx tsx
/**
 * Send a test render to the Discord gateway to test the full rendering pipeline.
 * This simulates what the control plane does when a run completes.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = dirname(fileURLToPath(import.meta.url));
const WS_URL = process.env.REX_CP_WS_URL || 'ws://127.0.0.1:7420/ws';
const TOKEN = process.env.REX_TOKEN || 'dev';
const GATEWAY_ID = process.argv[2] || 'discord-795e8a21';
const CHANNEL_ID = process.argv[3] || '1450887352795795526';
// Load test transcript
const transcriptPath = join(__dirname, 'fixtures', 'transcript-with-code.jsonl');
const transcriptContent = readFileSync(transcriptPath, 'utf-8');
const lines = transcriptContent.trim().split('\n');
let output = '[No content]';
// Extract last assistant response
for (let i = lines.length - 1; i >= 0; i--) {
    try {
        const entry = JSON.parse(lines[i]);
        if (entry.type === 'assistant' && entry.message?.content) {
            const texts = entry.message.content
                .filter((c) => c.type === 'text')
                .map((c) => c.text);
            if (texts.length > 0) {
                output = texts.join('\n');
                break;
            }
        }
    }
    catch { }
}
console.log('Connecting to control plane WebSocket...');
console.log(`Gateway: ${GATEWAY_ID}`);
console.log(`Channel: ${CHANNEL_ID}`);
console.log(`Content length: ${output.length} chars`);
// Connect as a "shadow" client to intercept and send messages
// Actually, we can't impersonate the control plane easily.
// Let's instead use a simple HTTP approach if available, or modify our approach.
// Alternative: Use the gateway's sendMessage via admin API but with pre-rendered content
// The issue is admin/send sends raw content, not through splitIntoChunks
// Let me just render locally and send chunks via admin/send
import { renderFrameToDiscordContent, splitIntoChunks, } from '../packages/gateway-discord/dist/render.js';
const frame = {
    runId: randomUUID(),
    projectId: 'test-project',
    phase: 'final',
    title: 'Test Render',
    blocks: [{ t: 'markdown', md: output }],
    statusLine: 'completed',
    updatedAt: Date.now(),
};
const discordContent = renderFrameToDiscordContent(frame, 2000);
const chunks = splitIntoChunks(discordContent, 2000);
console.log(`\nRendered to ${chunks.length} chunks:`);
for (let i = 0; i < chunks.length; i++) {
    console.log(`  Chunk ${i + 1}: ${chunks[i].length} chars`);
}
console.log('\nSending chunks to Discord...');
for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const res = await fetch('http://127.0.0.1:7420/admin/send', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-rex-token': TOKEN,
        },
        body: JSON.stringify({
            gatewayId: GATEWAY_ID,
            channelId: CHANNEL_ID,
            content: chunk,
        }),
    });
    if (!res.ok) {
        console.error(`Failed to send chunk ${i + 1}: ${res.status} ${await res.text()}`);
    }
    else {
        console.log(`Sent chunk ${i + 1}/${chunks.length}`);
    }
    // Small delay between messages
    if (i < chunks.length - 1) {
        await new Promise((r) => setTimeout(r, 500));
    }
}
console.log('\nDone!');
//# sourceMappingURL=send-test-render.js.map
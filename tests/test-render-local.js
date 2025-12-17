#!/usr/bin/env npx tsx
/**
 * Local test for Discord rendering logic.
 * Tests splitIntoChunks without needing control plane or Discord.
 *
 * Usage: npx tsx tests/test-render-local.ts [transcript-file]
 */
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractLastAssistantResponse } from '../packages/shared/dist/index.js';
import { splitIntoChunks } from '../packages/gateway-discord/dist/render.js';
const __dirname = dirname(fileURLToPath(import.meta.url));
const transcriptPath = process.argv[2] || join(__dirname, 'fixtures/transcript-with-code.jsonl');
const maxChars = parseInt(process.env.MAX_CHARS || '2000', 10);
console.log('=== Test Render Local ===');
console.log(`Transcript: ${transcriptPath}`);
console.log(`Max chars: ${maxChars}`);
console.log('');
// Extract the response (same as control plane does)
const content = extractLastAssistantResponse(transcriptPath);
console.log('=== Raw Content ===');
console.log(content);
console.log('');
console.log(`Length: ${content.length} chars`);
console.log('');
// Split into chunks (same as gateway-discord does)
const chunks = splitIntoChunks(content, maxChars);
console.log(`=== Split into ${chunks.length} chunks ===`);
console.log('');
for (let i = 0; i < chunks.length; i++) {
    console.log(`--- Chunk ${i + 1} (${chunks[i].length} chars) ---`);
    console.log(chunks[i]);
    console.log('');
}
// Validation
let hasErrors = false;
for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].length > maxChars) {
        console.error(`ERROR: Chunk ${i + 1} exceeds maxChars (${chunks[i].length} > ${maxChars})`);
        hasErrors = true;
    }
    // Check for nested code blocks (the bug we're fixing)
    const fenceCount = (chunks[i].match(/```/g) || []).length;
    if (fenceCount % 2 !== 0) {
        console.error(`ERROR: Chunk ${i + 1} has unbalanced code fences (${fenceCount} fences)`);
        hasErrors = true;
    }
}
if (!hasErrors) {
    console.log('=== All chunks valid ===');
}
process.exit(hasErrors ? 1 : 0);
//# sourceMappingURL=test-render-local.js.map
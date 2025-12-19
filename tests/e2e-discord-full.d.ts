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
export {};
//# sourceMappingURL=e2e-discord-full.d.ts.map

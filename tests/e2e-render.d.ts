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
export {};
//# sourceMappingURL=e2e-render.d.ts.map

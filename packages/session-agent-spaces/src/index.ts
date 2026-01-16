export { AgentSpacesBackend, type AgentSpacesBackendDeps } from './agent-spaces-backend.js';
export {
	AspClientBackend,
	type AspClientBackendConfig,
	type AspClientBackendDeps,
	type EmitRexEvent,
	type UpdateHarnessSessionId,
	mapAspEventToRexEvent,
	buildSpaceSpec,
} from './asp-client-backend.js';

// Re-export AgentEvent type from agent-spaces for testing
export type { AgentEvent as AspAgentEvent, SpaceSpec } from 'agent-spaces';
export * from './agent-sdk/index.js';
export * from './pi/index.js';

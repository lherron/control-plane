export {
	AspClientBackend,
	type AspClientBackendConfig,
	type AspClientBackendDeps,
	type EmitRexEvent,
	type UpdateContinuationKey,
	type ClearContinuationKey,
	mapAspEventToRexEvent,
	buildSpaceSpec,
} from './asp-client-backend.js';

// Re-export AgentEvent type from agent-spaces for testing
export type { AgentEvent as AspAgentEvent, SpaceSpec } from '@lherron/agent-spaces/runtime';

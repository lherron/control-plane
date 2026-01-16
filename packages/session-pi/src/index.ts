/**
 * @lherron/session-pi (deprecated) - use @lherron/session-agent-spaces.
 *
 * This package provides a SessionBackend implementation that runs
 * pi-coding-agent in-process and forwards its AgentSessionEvent stream
 * directly to Rex's EventHub.
 */

export {
	PiSessionBackend,
	type PiSessionBackendOptions,
	type PiHookEventBusAdapter,
	type EmitRexEvent,
} from './pi-backend.js';
export {
	PiSession,
	createPiSession,
	type PiSessionConfig,
	type PiSessionState,
} from './pi-session.js';
export { mapPiEventToRexEvent, type PiAgentSessionEvent } from './event-adapter.js';
export {
	createCPPermissionHook,
	type CPPermissionHookOptions,
} from './hooks/cp-permission-hook.js';

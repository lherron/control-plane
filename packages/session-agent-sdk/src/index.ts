// Deprecated: use @lherron/session-agent-spaces.
// Main exports
export { AgentSDKBackend, type AgentSDKBackendOptions } from './agent-sdk-backend.js';
export {
	AgentSDKSessionBackend,
	type AgentSDKSessionBackendOptions,
} from './agent-sdk-session-backend.js';
export {
	AgentSession,
	resolveSessionConfig,
	type AgentSessionConfig,
	type AgentSessionState,
} from './agent-session.js';
export {
	HooksBridge,
	processSDKMessage,
	type HookEventBusAdapter,
	type CanUseToolResult,
} from './hooks-bridge.js';
export { PromptQueue, type SDKUserMessage } from './prompt-queue.js';

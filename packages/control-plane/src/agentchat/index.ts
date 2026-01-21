/**
 * Agentchat module - Inter-agent communication for control-plane.
 *
 * This module provides the agentchat integration for enabling roster members
 * to communicate via broadcast/DM messages, with optional human participation.
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */

// Types
export type {
	AgentMetadata,
	AgentRow,
	MessageKind,
	MessageRow,
	CreateMessageParams,
	DeliveryStatus,
	DeliveryRow,
	CreateDeliveryParams,
	ClaimScope,
	ClaimRow,
	CreateClaimParams,
	InboxEntry,
	InjectParams,
	InjectResult,
	ListMessagesOptions,
	ListDirectMessagesOptions,
	ListDeliveriesOptions,
	// Bridge types
	MemberContext,
	BroadcastOpts,
	DmOpts,
	ClaimOpts,
	ReleaseOpts,
	SendResult,
	ClaimResult,
	ReleaseResult,
} from './types.js';

// Channel utilities
export {
	canonicalProjectChannel,
	isValidChannelName,
	buildAgentTarget,
	parseAgentTarget,
} from './channel.js';

// Bridge
export { AgentchatBridge } from './bridge.js';
export type { AgentchatBridgeDeps } from './bridge.js';

// Delivery Loop
export { DeliveryLoop } from './delivery-loop.js';
export type {
	DeliveryLoopDeps,
	DeliveryLoopStats,
	InjectAttemptResult,
	InjectFunction,
} from './delivery-loop.js';

// Injection API
export { createInjectFunction, truncateContent } from './inject.js';
export type { CreateInjectFunctionDeps, InjectParams as InjectFunctionParams } from './inject.js';

// Turn Triggering
export { TurnTrigger } from './trigger.js';
export type {
	TurnTriggerDeps,
	TriggerResult,
	TriggerTurnParams,
	TriggerRunManager,
} from './trigger.js';

// Inbox Context
export { InboxContextBuilder } from './inbox-context.js';
export type {
	InboxContextBuilderDeps,
	InboxContextResult,
	FormattedInboxMessage,
} from './inbox-context.js';

/**
 * Hook types for authoring hooks
 * Import from '@lherron/agent-spaces/hooks'
 */

export type HookEvent =
	| 'PreToolUse'
	| 'PostToolUse'
	| 'PreUserMessage'
	| 'PostUserMessage'
	| 'Notification'
	| 'Stop';

export interface PreToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
}

export interface PostToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_output: string;
	error?: string;
}

export interface PreUserMessagePayload {
	message: string;
}

export interface PostUserMessagePayload {
	message: string;
}

export interface NotificationPayload {
	type: string;
	message: string;
}

export interface StopPayload {
	reason: string;
}

export type HookPayload =
	| PreToolUsePayload
	| PostToolUsePayload
	| PreUserMessagePayload
	| PostUserMessagePayload
	| NotificationPayload
	| StopPayload
	| Record<string, unknown>;

export interface HookInput {
	event: HookEvent;
	payload: HookPayload;
	session_id: string;
	timestamp: string;
}

export interface HookOutput {
	/**
	 * For permission hooks (PreToolUse)
	 */
	decision?: 'allow' | 'deny';
	reason?: string;

	/**
	 * For modification hooks
	 */
	modified_input?: Record<string, unknown>;

	/**
	 * For notification/logging hooks
	 */
	continue?: boolean;
}

/**
 * Type guard for PreToolUse payload
 */
export function isPreToolUse(
	event: HookEvent,
	payload: HookPayload,
): payload is PreToolUsePayload {
	return event === 'PreToolUse';
}

/**
 * Type guard for PostToolUse payload
 */
export function isPostToolUse(
	event: HookEvent,
	payload: HookPayload,
): payload is PostToolUsePayload {
	return event === 'PostToolUse';
}

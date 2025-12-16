/**
 * Project configuration stored in state/projects.json
 */
export interface ProjectConfig {
	projectId: string;
	channelId: string;
	projectPath: string;
	tmuxSession: string;
	createdAt: string;
}

/**
 * Projects state file structure
 */
export interface ProjectsState {
	channels: Record<string, ProjectConfig>; // channelId -> ProjectConfig
	projects: Record<string, ProjectConfig>; // projectId -> ProjectConfig
}

/**
 * Hook event types matching Claude Code hooks
 */
export type HookEventType =
	| 'pre_tool_use'
	| 'permission_request'
	| 'post_tool_use'
	| 'stop'
	| 'notification';

/**
 * Base hook event structure
 */
export interface HookEvent<T = unknown> {
	type: HookEventType;
	projectId: string;
	timestamp: string;
	payload: T;
}

/**
 * Claude Code PreToolUse hook input
 */
export interface PreToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

/**
 * Claude Code PermissionRequest hook input
 */
export interface PermissionRequestPayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

/**
 * Claude Code PostToolUse hook input
 */
export interface PostToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_response: unknown;
	tool_use_id: string;
}

/**
 * Claude Code Stop hook input
 */
export interface StopPayload {
	transcript_path: string;
	stop_hook_active: boolean;
}

/**
 * Extended stop payload with parsed response
 */
export interface StopPayloadWithResponse extends StopPayload {
	assistant_response: string;
}

/**
 * Claude Code Notification hook input
 */
export interface NotificationPayload {
	notification_type: string;
	message: string;
}

/**
 * Progress entry in a ProgressMessage
 */
export interface ProgressEntry {
	id: string;
	icon: string;
	text: string;
	status: 'pending' | 'running' | 'completed' | 'failed';
}

/**
 * Serializable state for ProgressMessage
 */
export interface ProgressMessageState {
	channelId: string;
	messageIds: string[];
	entries: ProgressEntry[];
	statusLine: string | null;
	isFinalized: boolean;
}

/**
 * Message state for tracking Discord message edits
 */
export interface MessageState {
	discordMessageId: string;
	channelId: string;
	projectId: string;
	replyMessageId: string; // Keep for backwards compatibility
	status: 'processing' | 'awaiting_permission' | 'completed' | 'error';
	toolHistory: ToolHistoryEntry[]; // Keep for backwards compatibility
	progressState?: ProgressMessageState; // New: ProgressMessage state
	finalResponse?: string;
	createdAt: string;
	updatedAt: string;
}

/**
 * Tool execution history entry
 */
export interface ToolHistoryEntry {
	toolName: string;
	status: 'running' | 'completed' | 'failed';
	summary?: string;
	timestamp: string;
}

/**
 * Queued message for sequential processing
 */
export interface QueuedMessage {
	projectId: string;
	channelId: string;
	discordMessageId: string;
	replyMessageId: string;
	content: string;
	attachmentPaths: string[];
	timestamp: Date;
}

/**
 * Hook HTTP response
 */
export interface HookResponse {
	ok: boolean;
	error?: string;
	decision?: PermissionDecision;
}

/**
 * Permission decision from user (via Discord reaction)
 */
export interface PermissionDecision {
	behavior: 'allow' | 'deny';
	message?: string; // Reason for denial
}

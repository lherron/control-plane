import type { HookPermissionResponse, ProjectId } from '@lherron/shared';

/**
 * Interface for the HookEventBus that this bridge will emit to.
 * This allows the bridge to work with the control-plane's HookEventBus.
 */
export interface HookEventBusAdapter {
	emitHook(projectId: ProjectId, hook: Record<string, unknown>): void;
	requestPermission(
		projectId: ProjectId,
		hook: Record<string, unknown>,
	): Promise<HookPermissionResponse>;
	isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean;
}

/**
 * SDK tool use result for canUseTool callback.
 * This matches the SDK's PermissionResult type.
 */
export type CanUseToolResult =
	| { behavior: 'allow'; updatedInput: Record<string, unknown> }
	| { behavior: 'deny'; message: string; interrupt?: boolean };

/**
 * Bridge between Claude Agent SDK hooks and Rex HookEventBus.
 *
 * This bridge:
 * - Converts SDK hook events (PreToolUse, PostToolUse, etc.) to Rex hook format
 * - Handles permission decisions via the `canUseTool` callback
 * - Emits progress events to the HookEventBus
 */
export class HooksBridge {
	private currentToolUseId = 0;

	constructor(
		private readonly projectId: ProjectId,
		private readonly hookEventBus: HookEventBusAdapter,
		private readonly cwd?: string,
	) {}

	/**
	 * Create the canUseTool callback for the SDK.
	 * This is called by the SDK before each tool execution for permission checking.
	 */
	createCanUseToolCallback(): (
		toolName: string,
		toolInput: Record<string, unknown>,
		opts: { signal: AbortSignal },
	) => Promise<CanUseToolResult> {
		return async (toolName, toolInput, _opts) => {
			// Check if tool is auto-allowed by policy
			if (this.hookEventBus.isToolAutoAllowed(this.projectId, toolName)) {
				// Still emit PreToolUse for progress tracking
				this.emitPreToolUse(toolName, toolInput);
				return { behavior: 'allow', updatedInput: toolInput };
			}

			// Request permission via HookEventBus
			const hook = this.buildPreToolUseHook(toolName, toolInput);
			const response = await this.hookEventBus.requestPermission(this.projectId, hook);

			if (response.decision === 'allow') {
				return {
					behavior: 'allow',
					updatedInput: (response.updatedInput as Record<string, unknown>) ?? toolInput,
				};
			}
			return {
				behavior: 'deny',
				message: response.message ?? 'Permission denied',
				interrupt: response.interrupt,
			};
		};
	}

	/**
	 * Emit a PreToolUse hook event (for progress tracking).
	 */
	emitPreToolUse(toolName: string, toolInput: unknown): void {
		const hook = this.buildPreToolUseHook(toolName, toolInput);
		this.hookEventBus.emitHook(this.projectId, hook);
	}

	/**
	 * Emit a PostToolUse hook event (for progress tracking).
	 */
	emitPostToolUse(
		toolName: string,
		toolInput: unknown,
		toolResponse: unknown,
		toolUseId?: string,
	): void {
		const hook: Record<string, unknown> = {
			hook_event_name: 'PostToolUse',
			tool_name: toolName,
			tool_input: toolInput,
			tool_response: toolResponse,
			tool_use_id: toolUseId ?? this.generateToolUseId(),
			cwd: this.cwd,
		};
		this.hookEventBus.emitHook(this.projectId, hook);
	}

	/**
	 * Emit a Notification hook event.
	 */
	emitNotification(message: string): void {
		const hook: Record<string, unknown> = {
			hook_event_name: 'Notification',
			message,
			cwd: this.cwd,
		};
		this.hookEventBus.emitHook(this.projectId, hook);
	}

	/**
	 * Emit a Stop hook event (run completion).
	 */
	emitStop(transcriptPath?: string, lastResponse?: string): void {
		const hook: Record<string, unknown> = {
			hook_event_name: 'Stop',
			transcript_path: transcriptPath,
			last_response: lastResponse,
			cwd: this.cwd,
		};
		this.hookEventBus.emitHook(this.projectId, hook);
	}

	/**
	 * Emit a SessionEnd hook event.
	 */
	emitSessionEnd(): void {
		const hook: Record<string, unknown> = {
			hook_event_name: 'SessionEnd',
			cwd: this.cwd,
		};
		this.hookEventBus.emitHook(this.projectId, hook);
	}

	/**
	 * Build a PreToolUse hook payload.
	 */
	private buildPreToolUseHook(toolName: string, toolInput: unknown): Record<string, unknown> {
		const toolUseId = this.generateToolUseId();
		return {
			hook_event_name: 'PreToolUse',
			tool_name: toolName,
			tool_input: toolInput,
			tool_use_id: toolUseId,
			cwd: this.cwd,
		};
	}

	/**
	 * Generate a unique tool use ID for correlation.
	 */
	private generateToolUseId(): string {
		return `sdk-tool-${++this.currentToolUseId}`;
	}
}

/**
 * Process SDK output messages and emit corresponding hook events.
 *
 * @param message - SDK output message
 * @param bridge - HooksBridge to emit events to
 */
export function processSDKMessage(message: unknown, bridge: HooksBridge): void {
	if (!message || typeof message !== 'object') return;

	const msg = message as Record<string, unknown>;

	// Handle assistant messages (may contain tool_use blocks)
	if (msg.type === 'assistant' && msg.message) {
		const assistantMsg = msg.message as Record<string, unknown>;
		const content = assistantMsg.content;

		if (Array.isArray(content)) {
			for (const block of content) {
				if (block && typeof block === 'object') {
					const blockObj = block as Record<string, unknown>;

					// Tool use start
					if (blockObj.type === 'tool_use') {
						bridge.emitPreToolUse(blockObj.name as string, blockObj.input);
					}

					// Tool result (after tool execution)
					if (blockObj.type === 'tool_result') {
						bridge.emitPostToolUse(
							blockObj.tool_name as string,
							blockObj.tool_input,
							blockObj.content,
							blockObj.tool_use_id as string | undefined,
						);
					}
				}
			}
		}
	}

	// Note: result messages are handled by AgentSession.listenToOutput()
	// which extracts the response text and emits Stop with last_response
}

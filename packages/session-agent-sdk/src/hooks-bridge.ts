import type { HookPermissionResponse, ProjectId } from '@lherron/shared';
import {
	type CanUseToolResult,
	HooksBridge as ExecutionHooksBridge,
	processSDKMessage,
} from 'spaces-execution';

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
 * Bridge between Claude Agent SDK hooks and Rex HookEventBus.
 */
export class HooksBridge extends ExecutionHooksBridge {}

export { processSDKMessage, type CanUseToolResult, type HookPermissionResponse };

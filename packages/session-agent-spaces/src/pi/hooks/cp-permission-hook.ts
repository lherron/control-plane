import type { ProjectId } from '@lherron/shared';
import { type ExtensionFactory, createPermissionHook } from 'spaces-execution/pi-session';
import type { PiHookEventBusAdapter } from '../pi-backend.js';

export interface CPPermissionHookOptions {
	projectId: ProjectId;
	hookEventBus: PiHookEventBusAdapter;
	sessionId?: string;
	cwd?: string;
}

export function createCPPermissionHook(options: CPPermissionHookOptions): ExtensionFactory {
	return createPermissionHook({
		ownerId: options.projectId,
		hookEventBus: options.hookEventBus,
		sessionId: options.sessionId,
		cwd: options.cwd,
	});
}

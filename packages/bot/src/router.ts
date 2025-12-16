import type { ProjectConfig } from '@rex/shared';
import type { StateManager } from './state.js';

export class ChannelRouter {
	constructor(private state: StateManager) {}

	/**
	 * Get project configuration for a channel.
	 */
	getProject(channelId: string): ProjectConfig | undefined {
		return this.state.getProjectByChannel(channelId);
	}

	/**
	 * Get project by ID.
	 */
	getProjectById(projectId: string): ProjectConfig | undefined {
		return this.state.getProjectById(projectId);
	}

	/**
	 * List all registered projects.
	 */
	listProjects(): ProjectConfig[] {
		return this.state.listProjects();
	}
}

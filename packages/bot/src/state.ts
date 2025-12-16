import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type MessageState, type ProjectConfig, type ProjectsState, paths } from '@rex/shared';

export class StateManager {
	private projects: ProjectsState = { channels: {}, projects: {} };
	private messageStates: Map<string, MessageState> = new Map();
	private autoApproveProjects: Set<string> = new Set(); // Session-only, not persisted

	/**
	 * Initialize state manager, loading persisted state.
	 */
	async initialize(): Promise<void> {
		this.ensureDirectories();
		this.loadProjects();
	}

	/**
	 * Ensure state directories exist.
	 */
	private ensureDirectories(): void {
		const dirs = [dirname(paths.projectsJson()), paths.messagesDir(), paths.attachmentsDir()];

		for (const dir of dirs) {
			if (!existsSync(dir)) {
				mkdirSync(dir, { recursive: true });
			}
		}
	}

	/**
	 * Load projects from disk.
	 */
	private loadProjects(): void {
		const path = paths.projectsJson();
		console.log(`[rex] Loading projects from: ${path}`);
		if (existsSync(path)) {
			try {
				this.projects = JSON.parse(readFileSync(path, 'utf-8'));
				console.log(`[rex] Loaded ${Object.keys(this.projects.projects).length} projects`);
			} catch (error) {
				console.error('[rex] Failed to load projects.json:', error);
				this.projects = { channels: {}, projects: {} };
			}
		} else {
			console.log(`[rex] projects.json not found at ${path}`);
		}
	}

	/**
	 * Save projects to disk.
	 */
	private saveProjects(): void {
		writeFileSync(paths.projectsJson(), JSON.stringify(this.projects, null, 2));
	}

	/**
	 * Add a project mapping.
	 */
	addProject(project: ProjectConfig): void {
		this.projects.channels[project.channelId] = project;
		this.projects.projects[project.projectId] = project;
		this.saveProjects();
	}

	/**
	 * Remove a project mapping.
	 */
	removeProject(projectId: string): boolean {
		const project = this.projects.projects[projectId];
		if (!project) return false;

		delete this.projects.channels[project.channelId];
		delete this.projects.projects[projectId];
		this.saveProjects();
		return true;
	}

	/**
	 * Get project by channel ID.
	 */
	getProjectByChannel(channelId: string): ProjectConfig | undefined {
		return this.projects.channels[channelId];
	}

	/**
	 * Get project by project ID.
	 */
	getProjectById(projectId: string): ProjectConfig | undefined {
		return this.projects.projects[projectId];
	}

	/**
	 * List all projects.
	 */
	listProjects(): ProjectConfig[] {
		return Object.values(this.projects.projects);
	}

	/**
	 * Get message state for a project.
	 */
	async getMessageState(projectId: string): Promise<MessageState | undefined> {
		// Try memory first
		if (this.messageStates.has(projectId)) {
			return this.messageStates.get(projectId);
		}

		// Try disk
		const path = paths.messageState(projectId);
		if (existsSync(path)) {
			try {
				const state = JSON.parse(readFileSync(path, 'utf-8'));
				this.messageStates.set(projectId, state);
				return state;
			} catch {
				return undefined;
			}
		}

		return undefined;
	}

	/**
	 * Set message state for a project.
	 */
	async setMessageState(projectId: string, state: MessageState): Promise<void> {
		state.updatedAt = new Date().toISOString();
		this.messageStates.set(projectId, state);

		// Persist to disk
		const path = paths.messageState(projectId);
		writeFileSync(path, JSON.stringify(state, null, 2));
	}

	/**
	 * Clear message state for a project.
	 */
	clearMessageState(projectId: string): void {
		this.messageStates.delete(projectId);
	}

	/**
	 * Check if auto-approve is enabled for a project (session-only).
	 */
	isAutoApprove(projectId: string): boolean {
		return this.autoApproveProjects.has(projectId);
	}

	/**
	 * Enable auto-approve for a project (session-only).
	 */
	setAutoApprove(projectId: string, enabled: boolean): void {
		if (enabled) {
			this.autoApproveProjects.add(projectId);
			console.log(`[rex] Auto-approve enabled for ${projectId} (session-only)`);
		} else {
			this.autoApproveProjects.delete(projectId);
			console.log(`[rex] Auto-approve disabled for ${projectId}`);
		}
	}
}

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import type { Binding, ConversationRef, GatewayId, ProjectConfig, ProjectId } from '@lherron/shared';
import { getEffectiveProjectId } from '@lherron/shared';
import { atomicWriteJson, ensureDir } from './fs.js';

function conversationKey(conversation: ConversationRef): string {
	return [
		conversation.kind,
		conversation.workspaceId ?? '',
		conversation.channelId ?? '',
		conversation.threadId ?? '',
	].join(':');
}

function projectIdFromRoot(rootDir: string): string {
	const parts = rootDir.replace(/\/+$/, '').split('/');
	const last = parts[parts.length - 1] || 'project';
	return last.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

function canonicalPath(input: string): string {
	const trimmed = input.replace(/\/+$/, '');
	const abs = resolvePath(trimmed);
	try {
		return realpathSync(abs);
	} catch {
		try {
			return join(realpathSync(dirname(abs)), basename(abs));
		} catch {
			return abs;
		}
	}
}

type ProjectsFile = { projects: Record<string, ProjectConfig> };
type BindingsFile = { bindings: Binding[] };

function normalizeProjectCode(
	code?: ProjectConfig['code'],
): ProjectConfig['code'] {
	return {
		skills: code?.skills ?? [],
		hooks: code?.hooks ?? [],
		tools: code?.tools ?? [],
	};
}

const DEFAULT_ALWAYS_ALLOW_TOOLS = ['*'] as const;
const DEFAULT_PERMISSION_POLICY: ProjectConfig['permissionPolicy'] = {
	alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS],
};

function normalizePermissionPolicy(
	policy?: ProjectConfig['permissionPolicy'],
): ProjectConfig['permissionPolicy'] {
	if (!policy) return { ...DEFAULT_PERMISSION_POLICY };
	if (!Array.isArray(policy.alwaysAllowTools)) {
		return { ...policy, alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS] };
	}
	return policy;
}

export class ProjectRegistry {
	private projects = new Map<ProjectId, ProjectConfig>();
	private bindings = new Map<string, Binding>();

	constructor(private readonly stateDir: string) {}

	private projectsPath(): string {
		return join(this.stateDir, 'projects.json');
	}

	private bindingsPath(): string {
		return join(this.stateDir, 'bindings.json');
	}

	async load(): Promise<void> {
		ensureDir(this.stateDir);

		if (existsSync(this.projectsPath())) {
			const raw = JSON.parse(readFileSync(this.projectsPath(), 'utf-8')) as ProjectsFile;
			for (const [id, project] of Object.entries(raw.projects ?? {})) {
				this.projects.set(id, {
					...project,
					rootDir: canonicalPath(project.rootDir),
					permissionPolicy: normalizePermissionPolicy(project.permissionPolicy),
					code: normalizeProjectCode(project.code),
				});
			}
		}

		if (existsSync(this.bindingsPath())) {
			const raw = JSON.parse(readFileSync(this.bindingsPath(), 'utf-8')) as BindingsFile;
			for (const binding of raw.bindings ?? []) {
				this.bindings.set(binding.bindingId, binding);
			}
		}
	}

	listProjects(): ProjectConfig[] {
		return [...this.projects.values()].sort((a, b) => a.projectId.localeCompare(b.projectId));
	}

	getProject(projectId: ProjectId): ProjectConfig | undefined {
		// First check legacy projects
		const existing = this.projects.get(projectId);
		if (existing) return existing;

		// For bindings with spaces array, create an ephemeral ProjectConfig
		// when the effective projectId matches
		for (const binding of this.bindings.values()) {
			const effectiveId = getEffectiveProjectId(binding);
			if (effectiveId === projectId && binding.rootDir && binding.spaces) {
				return {
					projectId,
					rootDir: canonicalPath(binding.rootDir),
					createdAt: binding.createdAt,
					permissionPolicy: normalizePermissionPolicy(),
					sessionBackend: binding.sessionBackend,
					code: normalizeProjectCode(),
				};
			}
		}
		return undefined;
	}

	upsertProject(input: Partial<ProjectConfig> & { rootDir: string }): ProjectConfig {
		const rootDir = canonicalPath(input.rootDir);
		const projectId = input.projectId || projectIdFromRoot(rootDir);
		const project: ProjectConfig = {
			projectId,
			rootDir,
			createdAt: Date.now(),
			// Include optional fields if provided
			...(input.sessionBackend ? { sessionBackend: input.sessionBackend } : {}),
			permissionPolicy: normalizePermissionPolicy(input.permissionPolicy),
			code: normalizeProjectCode(input.code),
		};

		this.projects.set(projectId, project);
		this.persistProjects();
		return project;
	}

	updateProject(projectId: ProjectId, patch: Partial<ProjectConfig>): ProjectConfig {
		const existing = this.projects.get(projectId);
		if (!existing) throw new Error(`Unknown projectId: ${projectId}`);
		const nextCode = patch.code
			? {
					skills: patch.code.skills ?? existing.code.skills,
					hooks: patch.code.hooks ?? existing.code.hooks,
					tools: patch.code.tools ?? existing.code.tools,
				}
			: existing.code;
		const normalizedPatch: Partial<ProjectConfig> = {
			...patch,
			...(patch.rootDir ? { rootDir: canonicalPath(patch.rootDir) } : {}),
			...(patch.permissionPolicy
				? { permissionPolicy: normalizePermissionPolicy(patch.permissionPolicy) }
				: {}),
			code: nextCode,
		};
		const updated: ProjectConfig = { ...existing, ...normalizedPatch };
		this.projects.set(projectId, updated);
		this.persistProjects();
		return updated;
	}

	removeProject(projectId: ProjectId): boolean {
		const existed = this.projects.delete(projectId);
		if (existed) {
			for (const [id, binding] of this.bindings) {
				// Handle both legacy projectId and new spaces array
				if (binding.projectId === projectId) {
					this.bindings.delete(id);
				} else if (binding.spaces?.includes(projectId)) {
					// Remove projectId from the spaces array
					const updatedSpaces = binding.spaces.filter((s) => s !== projectId);
					if (updatedSpaces.length === 0) {
						// No more spaces, delete the binding
						this.bindings.delete(id);
					} else {
						// Update the binding with remaining spaces
						this.bindings.set(id, { ...binding, spaces: updatedSpaces });
					}
				}
			}
			this.persistProjects();
			this.persistBindings();
		}
		return existed;
	}

	/**
	 * Get all bindings that reference a given project (either as projectId or in spaces array).
	 */
	listBindingsForProject(projectId: ProjectId): Binding[] {
		return this.listBindings().filter(
			(b) => b.projectId === projectId || b.spaces?.includes(projectId),
		);
	}

	/**
	 * Get the effective project ID for a binding (for legacy compatibility).
	 * Returns the first space from the spaces array or the legacy projectId.
	 */
	getEffectiveProjectId(binding: Binding): ProjectId | undefined {
		return getEffectiveProjectId(binding);
	}

	listBindings(): Binding[] {
		return [...this.bindings.values()].sort((a, b) => a.createdAt - b.createdAt);
	}

	listBindingsForGateway(gatewayId: GatewayId): Binding[] {
		return this.listBindings().filter((b) => b.gatewayId === gatewayId);
	}

	upsertBinding(binding: Binding): Binding {
		const canonical: Binding = {
			...binding,
			bindingId: binding.bindingId || randomUUID(),
			createdAt: binding.createdAt || Date.now(),
		};

		const key = conversationKey(canonical.conversation);
		for (const [id, existing] of this.bindings) {
			if (
				existing.gatewayId === canonical.gatewayId &&
				conversationKey(existing.conversation) === key
			) {
				this.bindings.delete(id);
			}
		}

		this.bindings.set(canonical.bindingId, canonical);
		this.persistBindings();
		return canonical;
	}

	removeBinding(bindingId: string): boolean {
		const existed = this.bindings.delete(bindingId);
		if (existed) this.persistBindings();
		return existed;
	}

	resolveProjectIdForPath(path: string): ProjectId | undefined {
		const input = canonicalPath(path);
		let best: { id: ProjectId; len: number } | undefined;
		for (const project of this.projects.values()) {
			const root = canonicalPath(project.rootDir);
			if (!input.startsWith(root)) continue;
			if (!best || root.length > best.len) best = { id: project.projectId, len: root.length };
		}
		return best?.id;
	}

	private persistProjects(): void {
		const projects: Record<string, ProjectConfig> = {};
		for (const [id, project] of this.projects) projects[id] = project;
		atomicWriteJson(this.projectsPath(), { projects } satisfies ProjectsFile);
	}

	private persistBindings(): void {
		atomicWriteJson(this.bindingsPath(), { bindings: this.listBindings() } satisfies BindingsFile);
	}
}

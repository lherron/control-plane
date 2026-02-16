/**
 * ProjectRepositoryDb: SQLite-backed implementation of project and binding storage.
 *
 * Projects and bindings are stored in SQLite tables with JSON columns for complex
 * nested structures.
 *
 * Key behaviors:
 * - conversationKey normalization for binding deduplication
 * - Cascade deletion: removing a project deletes its bindings
 * - canonicalPath applied to all rootDir values
 * - In-memory cache for fast reads (write-through to DB)
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import type {
	Binding,
	ConversationRef,
	GatewayId,
	ProjectConfig,
	ProjectId,
} from '@lherron/shared';
import {
	PermissionPolicySchema,
	PersonaSchema,
	SessionBackendConfigSchema,
	createLogger,
} from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Helper Functions
// =============================================================================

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

// =============================================================================
// Row Types
// =============================================================================

interface ProjectRow {
	project_id: string;
	root_dir: string;
	created_at: number;
	permission_policy_json: string | null;
	session_backend_json: string | null;
	persona_json: string | null;
	wrkq_enabled: number | null;
	wrkq_display_name: string | null;
}

interface BindingRow {
	binding_id: string;
	gateway_id: string;
	project_id: string;
	session_id: string | null;
	session_backend_json: string | null;
	conversation_kind: string;
	conversation_workspace_id: string | null;
	conversation_channel_id: string | null;
	conversation_thread_id: string | null;
	conversation_user_id: string | null;
	conversation_key: string;
	verbose: number | null;
	agent_id: string | null;
	created_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

/**
 * Parse a JSON column with a Zod schema, logging a warning on validation failure.
 * Returns undefined if the column is null or validation fails.
 */
function parseJsonColumn<T>(
	column: string | null,
	schema: {
		safeParse(
			data: unknown,
		): { success: true; data: T } | { success: false; error: { message: string } };
	},
	columnName: string,
	projectId: string,
): T | undefined {
	if (!column) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(column);
	} catch {
		log.warn('project.json_parse_error', {
			trace: { projectId },
			data: { column: columnName },
		});
		return undefined;
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		log.warn('project.json_schema_invalid', {
			trace: { projectId },
			data: { column: columnName, error: result.error.message },
		});
		return undefined;
	}
	return result.data;
}

function projectRowToConfig(row: ProjectRow): ProjectConfig {
	const config: ProjectConfig = {
		projectId: row.project_id,
		rootDir: row.root_dir,
		createdAt: row.created_at,
	};

	config.permissionPolicy = parseJsonColumn(
		row.permission_policy_json,
		PermissionPolicySchema,
		'permission_policy_json',
		row.project_id,
	);
	config.sessionBackend = parseJsonColumn(
		row.session_backend_json,
		SessionBackendConfigSchema,
		'session_backend_json',
		row.project_id,
	);

	config.persona = parseJsonColumn(row.persona_json, PersonaSchema, 'persona_json', row.project_id);
	if (row.wrkq_enabled !== null) {
		config.wrkqEnabled = row.wrkq_enabled === 1;
	}
	if (row.wrkq_display_name) {
		config.wrkqDisplayName = row.wrkq_display_name;
	}

	// Normalize
	config.permissionPolicy = normalizePermissionPolicy(config.permissionPolicy);

	return config;
}

function bindingRowToBinding(row: BindingRow): Binding {
	const binding: Binding = {
		bindingId: row.binding_id,
		gatewayId: row.gateway_id as GatewayId,
		projectId: row.project_id,
		conversation: {
			kind: row.conversation_kind as ConversationRef['kind'],
			...(row.conversation_workspace_id ? { workspaceId: row.conversation_workspace_id } : {}),
			...(row.conversation_channel_id ? { channelId: row.conversation_channel_id } : {}),
			...(row.conversation_thread_id ? { threadId: row.conversation_thread_id } : {}),
			...(row.conversation_user_id ? { userId: row.conversation_user_id } : {}),
		},
		createdAt: row.created_at,
	};

	if (row.session_id) {
		binding.sessionId = row.session_id;
	}
	if (row.session_backend_json) {
		binding.sessionBackend = JSON.parse(row.session_backend_json);
	}
	if (row.verbose !== null) {
		binding.verbose = row.verbose === 1;
	}
	if (row.agent_id) {
		binding.agentId = row.agent_id;
	}

	return binding;
}

// =============================================================================
// ProjectRepositoryDb Class
// =============================================================================

export class ProjectRepositoryDb {
	private projects = new Map<ProjectId, ProjectConfig>();
	private bindings = new Map<string, Binding>();

	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	/**
	 * Load projects and bindings from SQLite into memory cache.
	 */
	async load(): Promise<void> {
		// Load projects
		const projectRows = this.db
			.prepare('SELECT * FROM projects ORDER BY project_id')
			.all() as ProjectRow[];

		for (const row of projectRows) {
			const config = projectRowToConfig(row);
			this.projects.set(config.projectId, config);
		}

		// Load bindings
		const bindingRows = this.db
			.prepare('SELECT * FROM bindings ORDER BY created_at')
			.all() as BindingRow[];

		for (const row of bindingRows) {
			const binding = bindingRowToBinding(row);
			this.bindings.set(binding.bindingId, binding);
		}
	}

	listProjects(): ProjectConfig[] {
		return [...this.projects.values()].sort((a, b) => a.projectId.localeCompare(b.projectId));
	}

	getProject(projectId: ProjectId): ProjectConfig | undefined {
		return this.projects.get(projectId);
	}

	upsertProject(input: Partial<ProjectConfig> & { rootDir: string }): ProjectConfig {
		const rootDir = canonicalPath(input.rootDir);
		const aliasId = (input as { spaceId?: string }).spaceId;
		const projectId = input.projectId || aliasId || projectIdFromRoot(rootDir);

		const project: ProjectConfig = {
			projectId,
			rootDir,
			createdAt: Date.now(),
			...(input.sessionBackend ? { sessionBackend: input.sessionBackend } : {}),
			...(input.persona ? { persona: input.persona } : {}),
			...(input.wrkqEnabled !== undefined ? { wrkqEnabled: input.wrkqEnabled } : {}),
			...(input.wrkqDisplayName ? { wrkqDisplayName: input.wrkqDisplayName } : {}),
			permissionPolicy: normalizePermissionPolicy(input.permissionPolicy),
		};

		// Upsert in DB — use ON CONFLICT to avoid DELETE+INSERT which would
		// cascade-delete bindings via the foreign key constraint
		this.db
			.prepare(
				`
				INSERT INTO projects (
					project_id, root_dir, created_at,
					permission_policy_json, session_backend_json,
					persona_json, wrkq_enabled, wrkq_display_name
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(project_id) DO UPDATE SET
					root_dir = excluded.root_dir,
					created_at = excluded.created_at,
					permission_policy_json = excluded.permission_policy_json,
					session_backend_json = excluded.session_backend_json,
					persona_json = excluded.persona_json,
					wrkq_enabled = excluded.wrkq_enabled,
					wrkq_display_name = excluded.wrkq_display_name
			`,
			)
			.run(
				project.projectId,
				project.rootDir,
				project.createdAt,
				project.permissionPolicy ? JSON.stringify(project.permissionPolicy) : null,
				project.sessionBackend ? JSON.stringify(project.sessionBackend) : null,
				project.persona ? JSON.stringify(project.persona) : null,
				project.wrkqEnabled !== undefined ? (project.wrkqEnabled ? 1 : 0) : null,
				project.wrkqDisplayName ?? null,
			);

		this.projects.set(projectId, project);
		return project;
	}

	updateProject(projectId: ProjectId, patch: Partial<ProjectConfig>): ProjectConfig {
		const existing = this.projects.get(projectId);
		if (!existing) throw new Error(`Unknown projectId: ${projectId}`);

		const normalizedPatch: Partial<ProjectConfig> = {
			...patch,
			...(patch.rootDir ? { rootDir: canonicalPath(patch.rootDir) } : {}),
			...(patch.permissionPolicy
				? { permissionPolicy: normalizePermissionPolicy(patch.permissionPolicy) }
				: {}),
		};

		const updated: ProjectConfig = { ...existing, ...normalizedPatch };

		// Update in DB
		this.db
			.prepare(
				`
				UPDATE projects SET
					root_dir = ?,
					permission_policy_json = ?,
					session_backend_json = ?,
					persona_json = ?,
					wrkq_enabled = ?,
					wrkq_display_name = ?
				WHERE project_id = ?
			`,
			)
			.run(
				updated.rootDir,
				updated.permissionPolicy ? JSON.stringify(updated.permissionPolicy) : null,
				updated.sessionBackend ? JSON.stringify(updated.sessionBackend) : null,
				updated.persona ? JSON.stringify(updated.persona) : null,
				updated.wrkqEnabled !== undefined ? (updated.wrkqEnabled ? 1 : 0) : null,
				updated.wrkqDisplayName ?? null,
				projectId,
			);

		this.projects.set(projectId, updated);
		return updated;
	}

	removeProject(projectId: ProjectId): boolean {
		const existed = this.projects.delete(projectId);
		if (existed) {
			// FK cascade will delete bindings in DB
			this.db.prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);

			// Also remove from in-memory cache
			for (const [id, binding] of this.bindings) {
				if (binding.projectId === projectId) {
					this.bindings.delete(id);
				}
			}
		}
		return existed;
	}

	listBindingsForProject(projectId: ProjectId): Binding[] {
		return this.listBindings().filter((b) => b.projectId === projectId);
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

		// Remove existing binding with same gateway + conversation key
		// (deduplication logic from registry.ts)
		for (const [id, existing] of this.bindings) {
			if (
				existing.gatewayId === canonical.gatewayId &&
				conversationKey(existing.conversation) === key
			) {
				this.db.prepare('DELETE FROM bindings WHERE binding_id = ?').run(id);
				this.bindings.delete(id);
			}
		}

		// Insert new binding
		this.db
			.prepare(
				`
			INSERT INTO bindings (
				binding_id, gateway_id, project_id, session_id,
				session_backend_json, conversation_kind,
				conversation_workspace_id, conversation_channel_id,
				conversation_thread_id, conversation_user_id,
				conversation_key, verbose, agent_id, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				canonical.bindingId,
				canonical.gatewayId,
				canonical.projectId,
				canonical.sessionId ?? null,
				canonical.sessionBackend ? JSON.stringify(canonical.sessionBackend) : null,
				canonical.conversation.kind,
				canonical.conversation.workspaceId ?? null,
				canonical.conversation.channelId ?? null,
				canonical.conversation.threadId ?? null,
				canonical.conversation.userId ?? null,
				key,
				canonical.verbose === undefined ? null : canonical.verbose ? 1 : 0,
				canonical.agentId ?? null,
				canonical.createdAt,
			);

		this.bindings.set(canonical.bindingId, canonical);
		return canonical;
	}

	removeBinding(bindingId: string): boolean {
		const existed = this.bindings.delete(bindingId);
		if (existed) {
			this.db.prepare('DELETE FROM bindings WHERE binding_id = ?').run(bindingId);
		}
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
}

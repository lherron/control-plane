/**
 * Import logic for migrating legacy JSON files to SQLite.
 *
 * This module handles the one-time import of:
 * - projects.json -> projects table
 * - bindings.json -> bindings table
 * - sessions/index.json -> sessions table
 *
 * Import is idempotent via cp_kv markers:
 * - cp.import.completed_at_ms: timestamp of successful import
 *
 * The import is transactional - all data is imported in a single transaction.
 * If import fails, the transaction is rolled back and can be retried.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve as resolvePath } from 'node:path';
import type {
	Binding,
	ProjectConfig,
	RunDetail,
	SessionRecord,
	SessionsIndex,
} from '@lherron/shared';
import type { Logger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { RecordingIndexFileV1, RecordingSummary } from '../recordings/types.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Import Markers (stored in cp_kv)
// =============================================================================

const IMPORT_COMPLETED_KEY = 'cp.import.completed_at_ms';

function hashBuffer(buffer: Buffer): string {
	return createHash('sha256').update(buffer).digest('hex');
}

// =============================================================================
// Helper Functions (matching registry.ts)
// =============================================================================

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

function conversationKey(conversation: Binding['conversation']): string {
	return [
		conversation.kind,
		conversation.workspaceId ?? '',
		conversation.channelId ?? '',
		conversation.threadId ?? '',
	].join(':');
}

const DEFAULT_ALWAYS_ALLOW_TOOLS = ['*'] as const;

function normalizePermissionPolicy(
	policy?: ProjectConfig['permissionPolicy'],
): ProjectConfig['permissionPolicy'] {
	if (!policy) return { alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS] };
	if (!Array.isArray(policy.alwaysAllowTools)) {
		return { ...policy, alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS] };
	}
	return policy;
}

function normalizeProjectCode(code?: ProjectConfig['code']): ProjectConfig['code'] {
	return {
		skills: code?.skills ?? [],
		hooks: code?.hooks ?? [],
		tools: code?.tools ?? [],
	};
}

// =============================================================================
// File Types
// =============================================================================

type ProjectsFile = { projects: Record<string, ProjectConfig> };
type BindingsFile = { bindings: Binding[] };

// =============================================================================
// Import Stats
// =============================================================================

export interface ImportStats {
	projects: number;
	bindings: number;
	sessions: number;
	runs: number;
	recordings: number;
	wrkqActors: number;
	skills: number;
	skillResources: number;
	hooks: number;
	tools: number;
	media: number;
	alreadyImported: boolean;
}

// =============================================================================
// Import Logic
// =============================================================================

/**
 * Check if import has already been completed.
 */
export function isImportCompleted(db: SqliteDatabase): boolean {
	const row = db.prepare('SELECT v FROM cp_kv WHERE k = ?').get(IMPORT_COMPLETED_KEY) as
		| { v: string }
		| undefined;
	return row !== undefined;
}

/**
 * Get import completion timestamp (if completed).
 */
export function getImportCompletedAt(db: SqliteDatabase): number | undefined {
	const row = db.prepare('SELECT v FROM cp_kv WHERE k = ?').get(IMPORT_COMPLETED_KEY) as
		| { v: string }
		| undefined;
	return row ? Number.parseInt(row.v, 10) : undefined;
}

/**
 * Import legacy data from JSON files into SQLite.
 *
 * This function is idempotent - if import has already been completed,
 * it returns early without re-importing.
 *
 * @param db SQLite database instance
 * @param stateDir Path to CP_STATE_DIR containing legacy files
 * @param logger Optional logger for progress
 * @returns Import statistics
 */
export function importLegacyData(
	db: SqliteDatabase,
	stateDir: string,
	logger?: Logger,
): ImportStats {
	// Check if already imported
	if (isImportCompleted(db)) {
		const completedAt = getImportCompletedAt(db);
		logger?.info('cp.db.import.skip', {
			message: 'SQLite import already completed',
			data: { completedAt: completedAt ? new Date(completedAt).toISOString() : undefined },
		});
		return {
			projects: 0,
			bindings: 0,
			sessions: 0,
			runs: 0,
			recordings: 0,
			wrkqActors: 0,
			skills: 0,
			skillResources: 0,
			hooks: 0,
			tools: 0,
			media: 0,
			alreadyImported: true,
		};
	}

	logger?.info('cp.db.import.start', {
		message: 'Starting SQLite import from legacy files',
		data: { stateDir },
	});

	const stats: ImportStats = {
		projects: 0,
		bindings: 0,
		sessions: 0,
		runs: 0,
		recordings: 0,
		wrkqActors: 0,
		skills: 0,
		skillResources: 0,
		hooks: 0,
		tools: 0,
		media: 0,
		alreadyImported: false,
	};

	// Run import in a transaction
	db.exec('BEGIN IMMEDIATE');

	try {
		// 1. Import projects
		const projectsPath = join(stateDir, 'projects.json');
		if (existsSync(projectsPath)) {
			const raw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
			const projects = Object.entries(raw.projects ?? {});

			const insertProject = db.prepare(`
				INSERT OR REPLACE INTO projects (
					project_id, root_dir, created_at,
					permission_policy_json, session_backend_json, personas_json,
					sidecar_json, agent_spaces_json, asp_target_json,
					wrkq_db_path, wrkq_enabled, wrkq_display_name
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const [id, project] of projects) {
				const normalizedRootDir = canonicalPath(project.rootDir);
				const normalizedPolicy = normalizePermissionPolicy(project.permissionPolicy);
				const normalizedCode = normalizeProjectCode(project.code);

				insertProject.run(
					id,
					normalizedRootDir,
					project.createdAt,
					normalizedPolicy ? JSON.stringify(normalizedPolicy) : null,
					project.sessionBackend ? JSON.stringify(project.sessionBackend) : null,
					project.personas ? JSON.stringify(project.personas) : null,
					project.sidecar ? JSON.stringify(project.sidecar) : null,
					project.agentSpaces ? JSON.stringify(project.agentSpaces) : null,
					project.aspTarget ? JSON.stringify(project.aspTarget) : null,
					project.wrkqDbPath ?? null,
					project.wrkqEnabled !== undefined ? (project.wrkqEnabled ? 1 : 0) : null,
					project.wrkqDisplayName ?? null,
				);
				stats.projects++;

				// Note: project code (skills, hooks, tools) is stored inline in the JSON
				// We don't import to project_code table here since it's complex.
				// The project_code tables are for future use when code is managed separately.
			}

			logger?.info('cp.db.import.projects', {
				message: `Imported ${stats.projects} projects`,
				data: { count: stats.projects },
			});
		}

		// 2. Import bindings (must come after projects for FK constraint)
		const bindingsPath = join(stateDir, 'bindings.json');
		if (existsSync(bindingsPath)) {
			const raw = JSON.parse(readFileSync(bindingsPath, 'utf-8')) as BindingsFile;
			const bindings = raw.bindings ?? [];

			const insertBinding = db.prepare(`
				INSERT OR REPLACE INTO bindings (
					binding_id, gateway_id, project_id, session_id,
					session_backend_json, conversation_kind,
					conversation_workspace_id, conversation_channel_id,
					conversation_thread_id, conversation_user_id,
					conversation_key, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const binding of bindings) {
				// Check if project exists
				const projectExists = db
					.prepare('SELECT 1 FROM projects WHERE project_id = ?')
					.get(binding.projectId);
				if (!projectExists) {
					logger?.warn('cp.db.import.binding.skip', {
						message: `Skipping binding ${binding.bindingId}: project ${binding.projectId} not found`,
						data: { bindingId: binding.bindingId, projectId: binding.projectId },
					});
					continue;
				}

				insertBinding.run(
					binding.bindingId,
					binding.gatewayId,
					binding.projectId,
					binding.sessionId ?? null,
					binding.sessionBackend ? JSON.stringify(binding.sessionBackend) : null,
					binding.conversation.kind,
					binding.conversation.workspaceId ?? null,
					binding.conversation.channelId ?? null,
					binding.conversation.threadId ?? null,
					binding.conversation.userId ?? null,
					conversationKey(binding.conversation),
					binding.createdAt,
				);
				stats.bindings++;
			}

			logger?.info('cp.db.import.bindings', {
				message: `Imported ${stats.bindings} bindings`,
				data: { count: stats.bindings },
			});
		}

		// 3. Import sessions (must come after projects for FK constraint)
		const sessionsPath = join(stateDir, 'sessions', 'index.json');
		if (existsSync(sessionsPath)) {
			const raw = JSON.parse(readFileSync(sessionsPath, 'utf-8')) as SessionsIndex;
			const sessions = raw.v === 1 && Array.isArray(raw.sessions) ? raw.sessions : [];

			const insertSession = db.prepare(`
				INSERT OR REPLACE INTO sessions (
					session_id, project_id, status, created_at, last_activity_at,
					name, description, backend_kind, backend_json, source_json, gateway_meta_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const session of sessions) {
				// Check if project exists
				const projectExists = db
					.prepare('SELECT 1 FROM projects WHERE project_id = ?')
					.get(session.projectId);
				if (!projectExists) {
					logger?.warn('cp.db.import.session.skip', {
						message: `Skipping session ${session.sessionId}: project ${session.projectId} not found`,
						data: { sessionId: session.sessionId, projectId: session.projectId },
					});
					continue;
				}

				insertSession.run(
					session.sessionId,
					session.projectId,
					session.status,
					session.createdAt,
					session.lastActivityAt,
					session.name ?? null,
					session.description ?? null,
					session.backendKind,
					session.backend ? JSON.stringify(session.backend) : null,
					session.source ? JSON.stringify(session.source) : null,
					session.gatewayMeta ? JSON.stringify(session.gatewayMeta) : null,
				);
				stats.sessions++;
			}

			logger?.info('cp.db.import.sessions', {
				message: `Imported ${stats.sessions} sessions`,
				data: { count: stats.sessions },
			});
		}

		// 4. Import runs (must come after projects and sessions for FK constraints)
		const runsDir = join(stateDir, 'runs');
		if (existsSync(runsDir)) {
			// Prefer individual run files over index (spec: runs/<runId>.json as truth)
			const runFiles = readdirSync(runsDir).filter(
				(f) => f.endsWith('.json') && f !== 'index.json',
			);

			const insertRun = db.prepare(`
				INSERT OR REPLACE INTO runs (
					run_id, project_id, session_id, status,
					created_at, completed_at,
					input_content, input_truncated, input_attachments_json, input_preview,
					progress_json, tool_history_json,
					response_content, response_truncated, error_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const runFile of runFiles) {
				try {
					const runPath = join(runsDir, runFile);
					const detail = JSON.parse(readFileSync(runPath, 'utf-8')) as RunDetail;

					// Check if project exists (required FK)
					const projectExists = db
						.prepare('SELECT 1 FROM projects WHERE project_id = ?')
						.get(detail.projectId);
					if (!projectExists) {
						logger?.warn('cp.db.import.run.skip', {
							message: `Skipping run ${detail.runId}: project ${detail.projectId} not found`,
							data: { runId: detail.runId, projectId: detail.projectId },
						});
						continue;
					}

					// Check if session exists (optional FK - can be null)
					let sessionId = detail.sessionId ?? null;
					if (sessionId) {
						const sessionExists = db
							.prepare('SELECT 1 FROM sessions WHERE session_id = ?')
							.get(sessionId);
						if (!sessionExists) {
							// Session not found - set to null per FK SET NULL semantics
							sessionId = null;
						}
					}

					const preview = detail.input.content.slice(0, 100);

					insertRun.run(
						detail.runId,
						detail.projectId,
						sessionId,
						detail.status,
						detail.createdAt,
						detail.completedAt ?? null,
						detail.input.content,
						detail.input.truncated !== undefined ? (detail.input.truncated ? 1 : 0) : null,
						detail.input.attachments ? JSON.stringify(detail.input.attachments) : null,
						preview,
						detail.progress ? JSON.stringify(detail.progress) : null,
						detail.toolHistory ? JSON.stringify(detail.toolHistory) : null,
						detail.response?.content ?? null,
						detail.response?.truncated !== undefined ? (detail.response.truncated ? 1 : 0) : null,
						detail.error ? JSON.stringify(detail.error) : null,
					);
					stats.runs++;
				} catch (err) {
					logger?.warn('cp.db.import.run.error', {
						message: `Failed to import run from ${runFile}`,
						data: { file: runFile, error: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			logger?.info('cp.db.import.runs', {
				message: `Imported ${stats.runs} runs`,
				data: { count: stats.runs },
			});
		}

		// 5. Import recordings (must come after projects for FK constraint)
		const recordingsDir = join(stateDir, 'recordings');
		const recordingsIndexPath = join(recordingsDir, 'index.json');
		if (existsSync(recordingsIndexPath)) {
			const raw = JSON.parse(readFileSync(recordingsIndexPath, 'utf-8')) as RecordingIndexFileV1;
			const recordings = raw.v === 1 && Array.isArray(raw.recordings) ? raw.recordings : [];

			const insertRecording = db.prepare(`
				INSERT OR REPLACE INTO recordings (
					recording_id, project_id, name, status,
					started_at, stopped_at, event_count,
					hook_counts_json, events_storage, events_root_kind, events_path
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const recording of recordings) {
				// Check if project exists (required FK)
				const projectExists = db
					.prepare('SELECT 1 FROM projects WHERE project_id = ?')
					.get(recording.projectId);
				if (!projectExists) {
					logger?.warn('cp.db.import.recording.skip', {
						message: `Skipping recording ${recording.recordingId}: project ${recording.projectId} not found`,
						data: { recordingId: recording.recordingId, projectId: recording.projectId },
					});
					continue;
				}

				// Try to read hook counts from meta.json if recording is stopped
				let hookCounts: Record<string, number> | null = null;
				if (recording.status === 'stopped') {
					const metaPath = join(recordingsDir, recording.recordingId, 'meta.json');
					if (existsSync(metaPath)) {
						try {
							const meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as {
								hookCounts?: Record<string, number>;
							};
							if (meta.hookCounts) {
								hookCounts = meta.hookCounts;
							}
						} catch {
							// Ignore meta read errors
						}
					}
				}

				// Events are file-backed
				const eventsRelativePath = `${recording.recordingId}/events.jsonl`;

				insertRecording.run(
					recording.recordingId,
					recording.projectId,
					recording.name,
					recording.status,
					recording.startedAt,
					recording.stoppedAt ?? null,
					recording.eventCount,
					hookCounts ? JSON.stringify(hookCounts) : null,
					'jsonl', // events_storage
					'cp_recordings_dir', // events_root_kind
					eventsRelativePath, // events_path
				);
				stats.recordings++;
			}

			logger?.info('cp.db.import.recordings', {
				message: `Imported ${stats.recordings} recordings`,
				data: { count: stats.recordings },
			});
		}

		// 6. Import wrkq actors
		const wrkqActorsPath = join(stateDir, 'wrkq-actors.json');
		if (existsSync(wrkqActorsPath)) {
			try {
				const raw = JSON.parse(readFileSync(wrkqActorsPath, 'utf-8')) as {
					v: number;
					actors: Array<{
						actor_id: string;
						slug: string;
						display_name?: string;
						role: string;
						meta?: Record<string, unknown>;
						created_at: string;
						updated_at: string;
					}>;
				};

				if (raw.v === 1 && Array.isArray(raw.actors)) {
					const insertActor = db.prepare(`
						INSERT OR REPLACE INTO wrkq_actors (
							actor_id, slug, display_name, role, meta_json,
							created_at_ms, updated_at_ms, created_at_iso, updated_at_iso
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					`);

					for (const actor of raw.actors) {
						const createdAtMs = new Date(actor.created_at).getTime();
						const updatedAtMs = new Date(actor.updated_at).getTime();

						insertActor.run(
							actor.actor_id,
							actor.slug,
							actor.display_name ?? null,
							actor.role,
							actor.meta ? JSON.stringify(actor.meta) : null,
							createdAtMs,
							updatedAtMs,
							actor.created_at,
							actor.updated_at,
						);
						stats.wrkqActors++;
					}

					logger?.info('cp.db.import.wrkq_actors', {
						message: `Imported ${stats.wrkqActors} wrkq actors`,
						data: { count: stats.wrkqActors },
					});
				}
			} catch (err) {
				logger?.warn('cp.db.import.wrkq_actors.error', {
					message: 'Failed to import wrkq actors',
					data: { error: err instanceof Error ? err.message : String(err) },
				});
			}
		}

		// 7. Import skills from skills/ directory
		const skillsDir = join(stateDir, 'skills');
		if (existsSync(skillsDir)) {
			const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
				.filter((d) => d.isDirectory())
				.map((d) => d.name);

			const insertSkill = db.prepare(`
				INSERT OR REPLACE INTO skill_catalog (
					skill_id, markdown, frontmatter_json, content_hash, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?)
			`);

			const insertResource = db.prepare(`
				INSERT OR REPLACE INTO skill_resources (
					skill_id, path, content, content_hash, size_bytes, mime_type, last_updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)
			`);

			for (const skillId of skillDirs) {
				const skillPath = join(skillsDir, skillId);
				const markdownPath = join(skillPath, 'SKILL.md');

				if (!existsSync(markdownPath)) {
					logger?.warn('cp.db.import.skill.skip', {
						message: `Skipping skill ${skillId}: SKILL.md not found`,
						data: { skillId },
					});
					continue;
				}

				try {
					const markdown = readFileSync(markdownPath, 'utf8');
					const contentHash = hashBuffer(Buffer.from(markdown));
					const now = Date.now();

					insertSkill.run(skillId, markdown, null, contentHash, now, now);
					stats.skills++;

					// Import resources (all files except SKILL.md)
					const entries = readdirSync(skillPath, { withFileTypes: true, recursive: true });
					for (const entry of entries) {
						if (!entry.isFile()) continue;

						// Get relative path - for recursive entries, entry.path contains the directory
						let fullPath: string;
						let relativePath: string;
						if (typeof entry.parentPath === 'string' || typeof entry.path === 'string') {
							// Node 20+ recursive mode returns entry.parentPath or entry.path as the dir
							const parentDir =
								(entry as { parentPath?: string }).parentPath ||
								(entry as { path?: string }).path ||
								skillPath;
							fullPath = join(parentDir, entry.name);
							relativePath = relative(skillPath, fullPath).replace(/\\/g, '/');
						} else {
							fullPath = join(skillPath, entry.name);
							relativePath = entry.name;
						}

						if (relativePath === 'SKILL.md') continue;

						const content = readFileSync(fullPath);
						const resourceHash = hashBuffer(content);
						const fileStat = statSync(fullPath);

						insertResource.run(
							skillId,
							relativePath,
							content,
							resourceHash,
							fileStat.size,
							null, // mime_type
							fileStat.mtimeMs,
						);
						stats.skillResources++;
					}
				} catch (err) {
					logger?.warn('cp.db.import.skill.error', {
						message: `Failed to import skill ${skillId}`,
						data: { skillId, error: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			logger?.info('cp.db.import.skills', {
				message: `Imported ${stats.skills} skills with ${stats.skillResources} resources`,
				data: { skills: stats.skills, resources: stats.skillResources },
			});
		}

		// 8. Import hooks from hooks/ directory
		const hooksDir = join(stateDir, 'hooks');
		if (existsSync(hooksDir)) {
			const hookDirs = readdirSync(hooksDir, { withFileTypes: true })
				.filter((d) => d.isDirectory())
				.map((d) => d.name);

			const insertHook = db.prepare(`
				INSERT OR REPLACE INTO hook_catalog (
					hook_id, name, events_json, typescript, content_hash, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)
			`);

			for (const hookId of hookDirs) {
				const hookPath = join(hooksDir, hookId);
				const typescriptPath = join(hookPath, 'hook.ts');
				const metaPath = join(hookPath, 'meta.json');

				if (!existsSync(typescriptPath) || !existsSync(metaPath)) {
					logger?.warn('cp.db.import.hook.skip', {
						message: `Skipping hook ${hookId}: hook.ts or meta.json not found`,
						data: { hookId },
					});
					continue;
				}

				try {
					const typescript = readFileSync(typescriptPath, 'utf8');
					const metaRaw = readFileSync(metaPath, 'utf8');
					const meta = JSON.parse(metaRaw) as {
						hookId: string;
						name: string;
						events: string[];
						contentHash: string;
						createdAt: number;
						updatedAt: number;
					};

					const contentHash = hashBuffer(Buffer.from(typescript));
					const eventsJson = JSON.stringify(meta.events);

					insertHook.run(
						hookId,
						meta.name,
						eventsJson,
						typescript,
						contentHash,
						meta.createdAt,
						meta.updatedAt,
					);
					stats.hooks++;
				} catch (err) {
					logger?.warn('cp.db.import.hook.error', {
						message: `Failed to import hook ${hookId}`,
						data: { hookId, error: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			logger?.info('cp.db.import.hooks', {
				message: `Imported ${stats.hooks} hooks`,
				data: { count: stats.hooks },
			});
		}

		// 9. Import tools from tools/ directory
		const toolsDir = join(stateDir, 'tools');
		if (existsSync(toolsDir)) {
			const toolDirs = readdirSync(toolsDir, { withFileTypes: true })
				.filter((d) => d.isDirectory())
				.map((d) => d.name);

			const insertTool = db.prepare(`
				INSERT OR REPLACE INTO tool_catalog (
					tool_id, name, description, schema_json, typescript, content_hash, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			`);

			for (const toolId of toolDirs) {
				const toolPath = join(toolsDir, toolId);
				const typescriptPath = join(toolPath, 'tool.ts');
				const metaPath = join(toolPath, 'meta.json');

				if (!existsSync(typescriptPath) || !existsSync(metaPath)) {
					logger?.warn('cp.db.import.tool.skip', {
						message: `Skipping tool ${toolId}: tool.ts or meta.json not found`,
						data: { toolId },
					});
					continue;
				}

				try {
					const typescript = readFileSync(typescriptPath, 'utf8');
					const metaRaw = readFileSync(metaPath, 'utf8');
					const meta = JSON.parse(metaRaw) as {
						toolId: string;
						name: string;
						description: string;
						schema: Record<string, unknown>;
						contentHash: string;
						createdAt: number;
						updatedAt: number;
					};

					const contentHash = hashBuffer(Buffer.from(typescript));
					const schemaJson = JSON.stringify(meta.schema);

					insertTool.run(
						toolId,
						meta.name,
						meta.description,
						schemaJson,
						typescript,
						contentHash,
						meta.createdAt,
						meta.updatedAt,
					);
					stats.tools++;
				} catch (err) {
					logger?.warn('cp.db.import.tool.error', {
						message: `Failed to import tool ${toolId}`,
						data: { toolId, error: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			logger?.info('cp.db.import.tools', {
				message: `Imported ${stats.tools} tools`,
				data: { count: stats.tools },
			});
		}

		// 10. Import media from media/ directory
		const mediaDir = join(stateDir, 'media');
		if (existsSync(mediaDir)) {
			const mediaFiles = readdirSync(mediaDir).filter((f) => f.endsWith('.json'));

			const insertMedia = db.prepare(`
				INSERT OR IGNORE INTO media (
					media_id, filename, mime_type, size_bytes, created_at,
					storage_kind, storage_root_kind, relative_path, data,
					project_id, run_id
				) VALUES (?, ?, ?, ?, ?, 'file', 'cp_media_dir', ?, NULL, NULL, NULL)
			`);

			for (const metaFile of mediaFiles) {
				try {
					const mediaId = metaFile.replace('.json', '');
					const metaPath = join(mediaDir, metaFile);
					const dataPath = join(mediaDir, `${mediaId}.bin`);

					// Only import if both meta and data files exist
					if (!existsSync(dataPath)) {
						logger?.warn('cp.db.import.media.skip', {
							message: `Skipping media ${mediaId}: data file not found`,
							data: { mediaId },
						});
						continue;
					}

					const meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as {
						id: string;
						filename?: string;
						mimeType?: string;
						size: number;
						createdAt: number;
					};

					const relativePath = `${mediaId}.bin`;

					insertMedia.run(
						meta.id,
						meta.filename ?? null,
						meta.mimeType ?? null,
						meta.size,
						meta.createdAt,
						relativePath,
					);
					stats.media++;
				} catch (err) {
					logger?.warn('cp.db.import.media.error', {
						message: `Failed to import media from ${metaFile}`,
						data: { file: metaFile, error: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			logger?.info('cp.db.import.media', {
				message: `Imported ${stats.media} media items`,
				data: { count: stats.media },
			});
		}

		// Mark import as completed
		const completedAt = Date.now();
		db.prepare('INSERT OR REPLACE INTO cp_kv (k, v) VALUES (?, ?)').run(
			IMPORT_COMPLETED_KEY,
			completedAt.toString(),
		);

		db.exec('COMMIT');

		logger?.info('cp.db.import.complete', {
			message: 'SQLite import completed successfully',
			data: { ...stats, completedAt: new Date(completedAt).toISOString() },
		});

		return stats;
	} catch (err) {
		db.exec('ROLLBACK');
		logger?.error('cp.db.import.failed', {
			message: 'SQLite import failed, rolled back',
			data: { error: err instanceof Error ? err.message : String(err) },
		});
		throw err;
	}
}

/**
 * Clear import marker to allow re-import.
 * Use with caution - mainly for development/testing.
 */
export function clearImportMarker(db: SqliteDatabase): void {
	db.prepare('DELETE FROM cp_kv WHERE k = ?').run(IMPORT_COMPLETED_KEY);
}

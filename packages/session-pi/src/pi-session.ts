import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import type {
	MaterializedManifestEntry,
	ProjectId,
	ProjectMaterializedManifest,
	PromptContext,
	RuntimeSettings,
} from '@lherron/shared';
import {
	type AgentSession,
	AuthStorage,
	type ExtensionAPI,
	type ExtensionFactory,
	SessionManager,
	type Skill,
	type ToolDefinition,
	buildSystemPrompt,
	createAgentSession,
	createCodingTools,
	discoverContextFiles,
	discoverAndLoadExtensions,
	discoverModels,
	discoverSkills,
	loadSettings,
} from '@mariozechner/pi-coding-agent';
import { type PiAgentSessionEvent, mapPiEventToRexEvent } from './event-adapter.js';
import { createCPPermissionHook } from './hooks/cp-permission-hook.js';
import type { EmitRexEvent, PiHookEventBusAdapter } from './pi-backend.js';
import { materializeSkills } from './skills/materializer.js';
import { transpileExtensionFactory, transpileToolFactory } from './transpiler/index.js';

function hasCredentials(path: string): boolean {
	if (!existsSync(path)) return false;
	try {
		const raw = readFileSync(path, 'utf8').trim();
		if (!raw) return false;
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		return Object.keys(parsed).length > 0;
	} catch {
		return false;
	}
}

function resolveAuthStoragePath(globalAgentDir: string): string {
	const authPath = join(globalAgentDir, 'auth.json');
	const oauthPath = join(globalAgentDir, 'oauth.json');
	if (hasCredentials(authPath)) return authPath;
	if (hasCredentials(oauthPath)) return oauthPath;
	if (existsSync(authPath)) return authPath;
	if (existsSync(oauthPath)) return oauthPath;
	return authPath;
}

function isToolDefinition(value: unknown): value is ToolDefinition {
	if (!value || typeof value !== 'object') return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.name === 'string' &&
		typeof record.label === 'string' &&
		typeof record.description === 'string' &&
		typeof record.execute === 'function' &&
		'parameters' in record
	);
}

/**
 * Configuration for creating a pi session.
 */
export interface PiSessionConfig {
	projectId: ProjectId;
	cwd: string;
	model?: string;
	provider?: string;
	thinkingLevel?: 'none' | 'low' | 'medium' | 'high';
	additionalTools?: string[];
	persistSessions?: boolean;
	stateDir?: string;
	projectCode?: import('@lherron/shared').ProjectConfig['code'];
	codeSource?: 'injected' | 'materialized';
	materializedDir?: string;
	materializedCwd?: 'project' | 'materialized';
	systemPrompt?: string;
	injectionProvider?: {
		getSessionInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
		consumeRunInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
	};
	/** Custom session path for threaded sessions (overrides default) */
	customSessionPath?: string;
	/** Custom session ID for threaded sessions (CP-canonical sessionId) */
	customSessionId?: string;
}

/**
 * State of a pi session.
 */
export type PiSessionState = 'idle' | 'running' | 'streaming' | 'stopped' | 'error';

/**
 * Wraps pi-coding-agent's AgentSession for Rex integration.
 *
 * This class:
 * - Creates and manages a pi AgentSession
 * - Subscribes to pi's event stream and forwards to Rex's EventHub
 * - Emits hooks for tool events (for legacy compatibility)
 * - Tracks session state and health
 *
 * KNOWN LIMITATION - Permission Gating:
 * Currently, pi tools execute before Rex's permission system can block them.
 * The emitHookForEvent() method emits hooks AFTER pi has already started/finished
 * tool execution, so Rex permission decisions can't prevent the action in time.
 *
 * Full permission integration would require:
 * 1. Wrapping pi tools with permission checks, or
 * 2. Using a pi pre-tool hook (if exposed) to block until Rex decision
 * 3. Returning a tool error result to the LLM if permission is denied
 *
 * For now, the pi backend operates in a "trusted mode" where tools execute
 * without Rex permission gating. Use the agent-sdk backend for full permission support.
 */
export class PiSession {
	private state: PiSessionState = 'idle';
	private lastActivityAt: number = Date.now();
	private sessionId: string;
	private currentRunId?: string;
	private materializedManifest?: ProjectMaterializedManifest | null;
	private resolvedAgentDir?: string;

	// Pi session components (set during start)
	private agentSession: AgentSession | null = null;
	private unsubscribe?: () => void;

	constructor(
		private readonly config: PiSessionConfig,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
	) {
		// Use CP-canonical sessionId if provided, otherwise generate one
		this.sessionId = config.customSessionId ?? `pi-${config.projectId}-${Date.now()}`;
	}

	/**
	 * Determine the agentDir to scope settings/skill discovery.
	 * When using materialized code, use the materialized directory.
	 * Otherwise, use a project-specific directory within stateDir.
	 * This prevents discovering skills from user's global ~/.pi or ~/.claude.
	 */
	private getAgentDir(): string | undefined {
		if (this.resolvedAgentDir !== undefined) return this.resolvedAgentDir;

		const materializedDir = this.resolveMaterializedDir();
		this.resolvedAgentDir =
			this.config.codeSource === 'materialized' && materializedDir
				? materializedDir
				: this.config.stateDir
					? join(this.config.stateDir, 'projects', this.config.projectId, 'agent')
					: undefined;

		return this.resolvedAgentDir;
	}

	/**
	 * Start the pi session.
	 */
	async start(): Promise<void> {
		if (this.state !== 'idle') {
			throw new Error(`Cannot start session in state: ${this.state}`);
		}

		try {
			const agentDir = this.getAgentDir();

			// Set up auth storage and model registry (like shim-lite does)
			const globalAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
			const authStorage = new AuthStorage(resolveAuthStoragePath(globalAgentDir));
			const modelRegistry = discoverModels(authStorage, globalAgentDir);

			// Find model if specified using the model registry
			let model = undefined;
			if (this.config.model && this.config.provider) {
				const found = modelRegistry.find(this.config.provider, this.config.model);
				model = found ?? undefined;
				if (!model) {
					console.warn(
						`[session-pi] Model not found: ${this.config.provider}:${this.config.model}. Falling back to defaults.`,
					);
				}
			}

			// Determine session manager based on config
			// Use custom session path if provided (for threaded sessions),
			// otherwise use default cwd-based path
			let sessionManager;
			if (!this.config.persistSessions) {
				sessionManager = SessionManager.inMemory();
			} else if (this.config.customSessionPath) {
				// Use custom path for session-specific persistence
				sessionManager = SessionManager.create(this.config.customSessionPath);
			} else {
				// Default: use space cwd
				sessionManager = SessionManager.create(this.config.cwd);
			}

			const projectSkills = await this.buildProjectSkills();
			const injectionSkills = await this.buildInjectionSkills();
			const projectHooks = await this.buildProjectHooks();
			const injectionHooks = await this.buildInjectionHooks();
			const projectTools = await this.buildProjectToolExtensions();
			const injectionTools = await this.buildInjectionToolExtensions();
			const extensions = [
				createCPPermissionHook({
					projectId: this.config.projectId,
					hookEventBus: this.hookEventBus,
					sessionId: this.sessionId,
					cwd: this.config.cwd,
				}),
				...projectHooks,
				...injectionHooks,
				...projectTools,
				...injectionTools,
			];
			const skills = [...projectSkills, ...injectionSkills];

			// Create the agent session using the SDK factory
			const appendPrompt = this.config.systemPrompt;

			const { session } = await createAgentSession({
				cwd: this.config.cwd,
				agentDir,
				model,
				thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
				authStorage,
				modelRegistry,
				...(appendPrompt
					? {
							systemPrompt: (defaultPrompt: string) => `${defaultPrompt}\n\n${appendPrompt}`,
						}
					: {}),
				additionalExtensionPaths: [...(this.config.additionalTools ?? [])],
				skills,
				extensions,
				sessionManager,
			});

			this.agentSession = session;

			// Subscribe to events and forward to Rex
			this.subscribeToEvents();

			this.state = 'running';
			this.lastActivityAt = Date.now();
		} catch (error) {
			this.state = 'error';
			throw error;
		}
	}

	private resolveMaterializedDir(): string | undefined {
		if (this.config.codeSource !== 'materialized' || !this.config.materializedDir) return undefined;
		if (this.config.materializedDir.startsWith('/')) return this.config.materializedDir;
		return resolvePath(this.config.cwd, this.config.materializedDir);
	}

	private async loadMaterializedManifest(): Promise<ProjectMaterializedManifest | null> {
		if (this.materializedManifest !== undefined) return this.materializedManifest;
		const materializedDir = this.resolveMaterializedDir();
		if (!materializedDir) {
			this.materializedManifest = null;
			return null;
		}
		try {
			const raw = await readFile(join(materializedDir, 'manifest.json'), 'utf8');
			const parsed = JSON.parse(raw) as ProjectMaterializedManifest;
			this.materializedManifest = parsed;
			return parsed;
		} catch {
			this.materializedManifest = null;
			return null;
		}
	}

	private async buildProjectSkills(): Promise<Skill[]> {
		if (this.config.codeSource === 'materialized') {
			const manifest = await this.loadMaterializedManifest();
			const materializedDir = this.resolveMaterializedDir();
			const agentDir = this.getAgentDir();
			if (!manifest || !materializedDir) {
				return discoverSkills(this.config.cwd, agentDir, loadSettings(this.config.cwd).skills);
			}
			const settings = loadSettings(this.config.cwd);
			const skillsSettings = settings.skills ?? {};
			const customDirectories = [
				...(skillsSettings.customDirectories ?? []),
				join(materializedDir, 'skills'),
			];
			const discoverySettings = {
				...skillsSettings,
				enablePiSpace: false,
				enableClaudeSpace: false,
				enableCodexUser: false,
				enableClaudeUser: false,
				enablePiUser: false,
				customDirectories,
			} as Parameters<typeof discoverSkills>[2];
			const discovered = discoverSkills(this.config.cwd, agentDir, discoverySettings);

			const enabledPaths = new Set(
				manifest.entries
					.filter((entry) => entry.kind === 'skill' && entry.enabled)
					.map((entry) => resolvePath(materializedDir, entry.path)),
			);

			return discovered.filter((skill) => {
				if (skill.source !== 'custom') return true;
				const resolved = resolvePath(skill.filePath);
				return enabledPaths.has(resolved);
			});
		}

		const settings = loadSettings(this.config.cwd);
		const agentDir = this.getAgentDir();
		// Disable all global/user skill discovery to only show project-specific skills
		// Only enable project-local discovery for project's .pi/skills or .claude/skills
		const skillsSettings = {
			...settings.skills,
			enablePiSpace: false,
			enableClaudeSpace: false,
			enableCodexUser: false,
			enableClaudeUser: false,
			enablePiUser: false,
			enableClaudeProject: true,
			enablePiProject: true,
		} as Parameters<typeof discoverSkills>[2];
		const discovered = discoverSkills(this.config.cwd, agentDir, skillsSettings);
		console.log('[pi-session] Skill discovery:', {
			cwd: this.config.cwd,
			agentDir,
			discoveredCount: discovered.length,
			skills: discovered.map((s) => ({ name: s.name, source: s.source })),
		});
		const projectSkills = this.config.projectCode?.skills ?? [];
		if (!this.config.stateDir || projectSkills.length === 0) {
			return discovered;
		}
		const materialized = await materializeSkills(
			this.config.projectId,
			projectSkills.sort((a, b) => a.priority - b.priority),
			this.config.stateDir,
		);
		return [...discovered, ...materialized];
	}

	private async buildProjectHooks(): Promise<ExtensionFactory[]> {
		if (this.config.codeSource === 'materialized') {
			const manifest = await this.loadMaterializedManifest();
			const materializedDir = this.resolveMaterializedDir();
			if (!manifest || !materializedDir) return [];
			const enabled = manifest.entries.filter(
				(entry): entry is MaterializedManifestEntry => entry.kind === 'hook' && entry.enabled,
			);
			const ordered = [...enabled].sort((a, b) => a.priority - b.priority);
			const result: ExtensionFactory[] = [];
			for (const hook of ordered) {
				const filePath = join(materializedDir, hook.path);
				const source = await readFile(filePath, 'utf8');
				const compiled = await transpileExtensionFactory(
					source,
					`${hook.name}.ts`,
					this.config.cwd,
				);
				result.push(compiled.module);
			}
			return result;
		}

		const hooks = this.config.projectCode?.hooks ?? [];
		const enabled = hooks.filter((entry) => entry.enabled);
		if (enabled.length === 0) return [];

		const result: ExtensionFactory[] = [];
		const ordered = [...enabled].sort((a, b) => a.priority - b.priority);
		for (const hook of ordered) {
			const compiled = await transpileExtensionFactory(
				hook.typescript,
				`${hook.name}.ts`,
				this.config.cwd,
			);
			result.push(compiled.module);
		}
		return result;
	}

	private async buildProjectToolExtensions(): Promise<ExtensionFactory[]> {
		if (this.config.codeSource === 'materialized') {
			const manifest = await this.loadMaterializedManifest();
			const materializedDir = this.resolveMaterializedDir();
			if (!this.config.stateDir || !manifest || !materializedDir) return [];
			const enabled = manifest.entries.filter(
				(entry): entry is MaterializedManifestEntry => entry.kind === 'tool' && entry.enabled,
			);
			if (enabled.length === 0) return [];
			const output: ExtensionFactory[] = [];
			for (const tool of [...enabled].sort((a, b) => a.priority - b.priority)) {
				const source = await readFile(join(materializedDir, tool.path), 'utf8');
				const compiled = await transpileToolFactory(source, `${tool.name}.ts`, this.config.cwd);
				output.push(this.wrapToolFactory(compiled.module));
			}
			return output;
		}

		const tools = this.config.projectCode?.tools ?? [];
		const enabled = tools.filter((entry) => entry.enabled);
		if (!this.config.stateDir || enabled.length === 0) return [];

		const output: ExtensionFactory[] = [];
		for (const tool of [...enabled].sort((a, b) => a.priority - b.priority)) {
			const compiled = await transpileToolFactory(
				tool.typescript,
				`${tool.name}.ts`,
				this.config.cwd,
			);
			output.push(this.wrapToolFactory(compiled.module));
		}
		return output;
	}

	private wrapToolFactory(
		factory: (pi: ExtensionAPI & { cwd?: string }) => unknown,
	): ExtensionFactory {
		return (pi) => {
			const legacyApi = pi as ExtensionAPI & { cwd?: string };
			legacyApi.cwd = this.config.cwd;
			const result = factory(legacyApi);
			if (Array.isArray(result)) {
				for (const tool of result) {
					if (isToolDefinition(tool)) {
						pi.registerTool(tool);
					}
				}
				return;
			}
			if (isToolDefinition(result)) {
				pi.registerTool(result);
			}
		};
	}

	private getSessionInjections() {
		return this.config.injectionProvider?.getSessionInjections(this.sessionId) ?? [];
	}

	private async buildInjectionSkills(): Promise<Skill[]> {
		const injections = this.getSessionInjections().filter((entry) => entry.kind === 'skill');
		if (!this.config.stateDir || injections.length === 0) return [];

		const baseDir = join(this.config.stateDir, 'sessions', this.sessionId, 'skills');
		const result: Skill[] = [];
		for (const injection of injections) {
			const safeName = injection.name
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-+|-+$/g, '')
				.replace(/-{2,}/g, '-');
			const dirName = safeName || `skill-${injection.injectionId}`;
			const skillDir = join(baseDir, dirName);
			const skillPath = join(skillDir, 'SKILL.md');
			await mkdir(skillDir, { recursive: true });
			await writeFile(skillPath, injection.markdown, 'utf8');
			result.push({
				name: injection.name,
				description: injection.description,
				filePath: skillPath,
				baseDir: skillDir,
				source: 'rex-injection',
			});
		}
		return result;
	}

	private async buildInjectionHooks(): Promise<ExtensionFactory[]> {
		const injections = this.getSessionInjections().filter((entry) => entry.kind === 'hook');
		if (injections.length === 0) return [];

		const result: ExtensionFactory[] = [];
		for (const injection of injections) {
			const compiled = await transpileExtensionFactory(
				injection.typescript,
				`${injection.name}.ts`,
				this.config.cwd,
			);
			result.push(compiled.module);
		}
		return result;
	}

	private async buildInjectionToolExtensions(): Promise<ExtensionFactory[]> {
		const injections = this.getSessionInjections().filter((entry) => entry.kind === 'tool');
		if (!this.config.stateDir || injections.length === 0) return [];

		const output: ExtensionFactory[] = [];
		for (const injection of injections) {
			const compiled = await transpileToolFactory(
				injection.typescript,
				`${injection.name}.ts`,
				this.config.cwd,
			);
			output.push(this.wrapToolFactory(compiled.module));
		}
		return output;
	}

	/**
	 * Send a prompt to the pi session.
	 * @param text The prompt text
	 * @param runId The CP-assigned run ID to correlate events with
	 */
	async sendPrompt(text: string, runId?: string): Promise<void> {
		if (this.state !== 'running' || !this.agentSession) {
			throw new Error(`Cannot send prompt in state: ${this.state}`);
		}

		this.lastActivityAt = Date.now();
		this.state = 'streaming';

		try {
			// Use CP's runId if provided, otherwise generate one
			this.currentRunId = runId ?? `run-${Date.now()}`;

			// Call pi's prompt method
			await this.agentSession.prompt(text);
		} catch (error) {
			console.error('[session-pi] Error in sendPrompt:', error);
			throw error;
		} finally {
			this.state = 'running';
		}
	}

	/**
	 * Stop the pi session.
	 */
	async stop(reason?: string): Promise<void> {
		if (this.state === 'stopped') return;

		// Unsubscribe from events
		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = undefined;
		}

		// Abort any running operations
		if (this.agentSession) {
			this.agentSession.abort();
		}

		// Emit a hook for session end
		this.hookEventBus.emitHook(this.config.projectId, {
			hook_event_name: 'SessionEnd',
			reason,
			cwd: this.config.cwd,
		});

		this.state = 'stopped';
	}

	/**
	 * Check if the session is healthy.
	 */
	isHealthy(): boolean {
		return this.state === 'running' || this.state === 'streaming';
	}

	/**
	 * Get the session ID.
	 */
	getSessionId(): string {
		return this.sessionId;
	}

	/**
	 * Get the last activity timestamp.
	 */
	getLastActivityAt(): number {
		return this.lastActivityAt;
	}

	/**
	 * Get the current state.
	 */
	getState(): PiSessionState {
		return this.state;
	}

	async previewPrompt(userPrompt?: string): Promise<PromptContext> {
		const settings = loadSettings(this.config.cwd);
		const agentDir = this.getAgentDir();
		const globalAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
		const authStorage = new AuthStorage(resolveAuthStoragePath(globalAgentDir));
		const modelRegistry = discoverModels(authStorage, globalAgentDir);
		const contextFiles = discoverContextFiles(this.config.cwd, agentDir);
		const skills = await this.buildProjectSkills();
		const builtInTools = createCodingTools(this.config.cwd);
		const materializedManifest =
			this.config.codeSource === 'materialized' ? await this.loadMaterializedManifest() : null;
		const materializedDir = this.resolveMaterializedDir();

		const projectCode =
			this.config.codeSource === 'materialized' && materializedManifest && materializedDir
				? {
						skills: materializedManifest.entries
							.filter((entry) => entry.kind === 'skill')
							.map((entry) => ({
								codeId: entry.codeId,
								name: entry.name,
								description: entry.kind === 'skill' ? (entry.description ?? '') : '',
								contentHash: entry.contentHash,
								filePath: join(materializedDir, entry.path),
								enabled: entry.enabled,
							})),
						hooks: materializedManifest.entries
							.filter((entry) => entry.kind === 'hook')
							.map((entry) => ({
								codeId: entry.codeId,
								name: entry.name,
								events: entry.kind === 'hook' ? (entry.events ?? []) : [],
								contentHash: entry.contentHash,
								enabled: entry.enabled,
							})),
						tools: materializedManifest.entries
							.filter((entry) => entry.kind === 'tool')
							.map((entry) => ({
								codeId: entry.codeId,
								name: entry.name,
								description: entry.kind === 'tool' ? (entry.description ?? '') : '',
								schema: entry.kind === 'tool' ? (entry.schema ?? {}) : {},
								contentHash: entry.contentHash,
								enabled: entry.enabled,
							})),
					}
				: {
						skills:
							this.config.projectCode?.skills.map((skill) => ({
								codeId: skill.codeId,
								name: skill.name,
								description: skill.description,
								contentHash: skill.contentHash,
								filePath: this.skillPathForCode(skill.codeId, skill.name),
								enabled: skill.enabled,
							})) ?? [],
						hooks:
							this.config.projectCode?.hooks.map((hook) => ({
								codeId: hook.codeId,
								name: hook.name,
								events: hook.events,
								contentHash: hook.contentHash,
								enabled: hook.enabled,
							})) ?? [],
						tools:
							this.config.projectCode?.tools.map((tool) => ({
								codeId: tool.codeId,
								name: tool.name,
								description: tool.description,
								schema: tool.schema,
								contentHash: tool.contentHash,
								enabled: tool.enabled,
							})) ?? [],
					};

		const projectTools = projectCode.tools.filter((entry) => entry.enabled);
		const projectHooks = projectCode.hooks.filter((entry) => entry.enabled);

		const appendPrompt = this.config.systemPrompt;
		const basePrompt = buildSystemPrompt({
			cwd: this.config.cwd,
			contextFiles: [],
			skills: [],
			...(appendPrompt ? { appendPrompt } : {}),
		});

		const composedPrompt = buildSystemPrompt({
			cwd: this.config.cwd,
			contextFiles,
			skills,
			...(appendPrompt ? { appendPrompt } : {}),
		});

		const requestMessages = [
			{ role: 'system' as const, content: composedPrompt },
			{ role: 'user' as const, content: userPrompt ?? '' },
		];

		const resolvedProvider = this.config.provider ?? settings.defaultProvider ?? 'unknown';
		const resolvedModel = this.config.model ?? settings.defaultModel ?? 'unknown';
		const modelInfo =
			this.config.provider && this.config.model
				? (modelRegistry.find(this.config.provider, this.config.model) ?? undefined)
				: resolvedProvider && resolvedModel
					? (modelRegistry.find(resolvedProvider, resolvedModel) ?? undefined)
					: undefined;

		const compaction = settings.compaction ?? {};
		const retry = settings.retry ?? {};
		const skillsSettings = settings.skills ?? {};
		const runtimeSettings: RuntimeSettings = {
			queueMode: settings.followUpMode ?? settings.steeringMode ?? 'all',
			compaction: {
				enabled: compaction.enabled ?? false,
				reserveTokens: compaction.reserveTokens ?? 0,
				keepRecentTokens: compaction.keepRecentTokens ?? 0,
			},
			retry: {
				enabled: retry.enabled ?? false,
				maxRetries: retry.maxRetries ?? 0,
				baseDelayMs: retry.baseDelayMs ?? 0,
			},
			hookTimeout: 0,
			skills: {
				enabled: skillsSettings.enabled ?? true,
				include: skillsSettings.includeSkills,
				exclude: skillsSettings.ignoredSkills,
				customDirs: skillsSettings.customDirectories,
			},
		};

		const toolPathPrefix =
			this.config.codeSource === 'materialized' ? 'rex-materialized' : 'rex-project';
		const tools = [
			...builtInTools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				schema: tool.parameters as Record<string, unknown>,
				source: 'builtin' as const,
			})),
			...projectTools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				schema: tool.schema,
				source: 'custom' as const,
				path: `${toolPathPrefix}:${tool.codeId}`,
			})),
		];

		const extensionDefinitions = agentDir
			? await discoverAndLoadExtensions(settings.extensions ?? [], this.config.cwd, agentDir)
			: await discoverAndLoadExtensions(settings.extensions ?? [], this.config.cwd);
		for (const { path, error } of extensionDefinitions.errors) {
			console.error(`Failed to load extension "${path}": ${error}`);
		}
		const hookPathPrefix =
			this.config.codeSource === 'materialized' ? 'rex-materialized' : 'rex-project';
		const hooks = [
			...extensionDefinitions.extensions.map((extension) => ({
				path: extension.path,
				events: [...extension.handlers.keys()],
			})),
			...projectHooks.map((hook) => ({
				path: `${hookPathPrefix}:${hook.codeId}`,
				events: hook.events,
			})),
		];

		const sessionInjections = this.getSessionInjections();

		const projectCodePreview = projectCode;

		const promptContext: PromptContext = {
			sessionId: this.sessionId,
			runId: this.currentRunId ?? `preview-${Date.now()}`,
			projectId: this.config.projectId,
			cwd: this.config.cwd,
			basePrompt,
			contextFiles: contextFiles.map((file) => ({
				path: file.path,
				content: file.content,
				source: file.path.includes(this.config.cwd) ? 'project' : 'global',
			})),
			skills: skills.map((skill) => ({
				name: skill.name,
				description: skill.description,
				path: skill.filePath,
				source: skill.source,
			})),
			tools,
			hooks,
			projectCode: projectCodePreview,
			injections: {
				skills: sessionInjections
					.filter((entry) => entry.kind === 'skill')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						description: entry.description,
						contentHash: entry.contentHash,
						filePath: this.injectionSkillPath(entry.injectionId, entry.name),
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
				hooks: sessionInjections
					.filter((entry) => entry.kind === 'hook')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						events: entry.events,
						contentHash: entry.contentHash,
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
				tools: sessionInjections
					.filter((entry) => entry.kind === 'tool')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						description: entry.description,
						schema: entry.schema,
						contentHash: entry.contentHash,
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
			},
			staticOverrides: appendPrompt ? { mode: 'append', appendPrompt } : { mode: 'append' },
			userPrompt,
			settings: runtimeSettings,
			model: {
				provider: modelInfo?.provider ?? resolvedProvider,
				id: modelInfo?.id ?? resolvedModel,
				thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
				contextWindow: modelInfo?.contextWindow ?? 0,
			},
			composedPrompt,
			requestMessages,
			timestamp: Date.now(),
			tokenEstimate: this.estimateTokens(requestMessages),
		};

		return promptContext;
	}

	private skillPathForCode(codeId: string, name: string): string {
		if (!this.config.stateDir) return '';
		const safeName = name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.replace(/-{2,}/g, '-');
		const dirName = safeName || `skill-${codeId}`;
		return join(
			this.config.stateDir,
			'projects',
			this.config.projectId,
			'skills',
			dirName,
			'SKILL.md',
		);
	}

	private injectionSkillPath(injectionId: string, name: string): string {
		if (!this.config.stateDir) return '';
		const safeName = name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.replace(/-{2,}/g, '-');
		const dirName = safeName || `skill-${injectionId}`;
		return join(this.config.stateDir, 'sessions', this.sessionId, 'skills', dirName, 'SKILL.md');
	}

	private estimateTokens(messages: Array<{ content: string }>): number {
		const chars = messages.reduce((sum, msg) => sum + msg.content.length, 0);
		return Math.ceil(chars / 4);
	}

	/**
	 * Map Rex thinking level to pi thinking level.
	 * Pi uses "off" instead of "none".
	 */
	private mapThinkingLevel(
		level?: 'none' | 'low' | 'medium' | 'high',
	): 'off' | 'low' | 'medium' | 'high' {
		if (!level || level === 'none') {
			return 'off';
		}
		return level;
	}

	/**
	 * Subscribe to pi's event stream and forward to Rex.
	 */
	private subscribeToEvents(): void {
		if (!this.agentSession) {
			console.warn('[session-pi] AgentSession not available');
			return;
		}

		this.unsubscribe = this.agentSession.subscribe((event) => {
			this.lastActivityAt = Date.now();

			// Cast SDK event to our local type for the event adapter
			const piEvent = event as PiAgentSessionEvent;

			// Map pi event to Rex event(s)
			const rexEvents = mapPiEventToRexEvent(piEvent, this.config.projectId, this.currentRunId);

			// Emit each Rex event
			for (const rexEvent of rexEvents) {
				this.emitRexEvent(this.config.projectId, rexEvent, this.currentRunId);
			}

			// Also emit hooks for tool lifecycle events (for legacy compatibility)
			this.emitHookForEvent(piEvent);
		});
	}

	/**
	 * Emit hooks for pi events (legacy compatibility with hook-based systems).
	 * Includes session_id for proper session-scoped routing.
	 */
	private emitHookForEvent(event: PiAgentSessionEvent): void {
		switch (event.type) {
			case 'tool_execution_start':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'PreToolUse',
					tool_name: event.toolName,
					tool_input: event.args,
					tool_use_id: event.toolCallId,
					cwd: this.config.cwd,
					session_id: this.sessionId,
				});
				break;

			case 'tool_execution_end':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'PostToolUse',
					tool_name: event.toolName,
					tool_input: event.args,
					tool_response: event.result,
					tool_use_id: event.toolCallId,
					is_error: event.isError,
					cwd: this.config.cwd,
					session_id: this.sessionId,
				});
				break;

			case 'agent_end':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'Stop',
					cwd: this.config.cwd,
					session_id: this.sessionId,
				});
				break;
		}
	}
}

/**
 * Create a new PiSession instance.
 */
export async function createPiSession(
	config: PiSessionConfig,
	hookEventBus: PiHookEventBusAdapter,
	emitRexEvent: EmitRexEvent,
): Promise<PiSession> {
	return new PiSession(config, hookEventBus, emitRexEvent);
}

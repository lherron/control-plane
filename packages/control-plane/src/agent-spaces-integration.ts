/**
 * Agent Spaces Integration (v2)
 *
 * Provides integration between control-plane and spaces-* v2 for
 * composable space management and Claude plugin materialization.
 *
 * Projects can specify spaces via:
 * - agentSpaces: inline array of space refs
 * - aspTarget: passthrough to an asp-targets.toml target
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import {
	PathResolver,
	type Sha256Integrity,
	type SkillMetadata,
	type SpaceKey,
	type SpaceRefString,
	ensureDir,
	parseSpaceRef,
	readTargetsToml,
} from 'spaces-config';
import { materializeFromRefs } from 'spaces-execution';

const log = createLogger({ component: 'control-plane' });

export interface AgentSpacesConfig {
	/** Spaces home directory. Reads CP_SPACES_HOME or ASP_HOME. */
	aspHome: string;
	/** Registry git repo path override (defaults to <aspHome>/repo). */
	registryPath?: string;
	/** Directory for storing per-project spaces lock files. */
	lockDir: string;
	/** How long to keep cached materializations in memory (ms). Default: 1 hour */
	materializeTtlMs: number;
	/** Whether to fetch registry updates when resolving (default: true). */
	fetchRegistry: boolean;
	/** Force re-materialization even if cached (default: false). */
	refresh: boolean;
}

export function defaultAgentSpacesConfig(): AgentSpacesConfig {
	const aspHome = process.env.CP_SPACES_HOME || process.env.ASP_HOME || join(homedir(), '.asp');
	const stateDir = process.env.CP_STATE_DIR || join(homedir(), '.control-plane', 'state');
	return {
		aspHome,
		registryPath: process.env.CP_SPACES_REGISTRY_PATH || process.env.ASP_REGISTRY_PATH,
		lockDir: process.env.CP_SPACES_LOCK_DIR || join(stateDir, 'spaces'),
		materializeTtlMs: Number(process.env.CP_SPACES_MATERIALIZE_TTL_MS) || 3600000,
		fetchRegistry: process.env.CP_SPACES_FETCH_REGISTRY !== '0',
		refresh: process.env.CP_SPACES_REFRESH === '1',
	};
}

export interface AgentSpaceSkill {
	name: string;
	sourcePath: string;
	pluginDir: string;
}

export interface MaterializedAgentSpaces {
	/** Unique ID for this materialization */
	materializeId: string;
	/** Space references that were composed */
	refs: SpaceRefString[];
	/** Resolved load order */
	spaceKeys: SpaceKey[];
	/** Environment hash (lock target envHash) */
	envHash: Sha256Integrity;
	/** Plugin directories in load order */
	pluginDirs: string[];
	/** Discovered skills in load order */
	skills: AgentSpaceSkill[];
	/** When this was materialized */
	materializedAt: number;
	/** When this expires */
	expiresAt: number;
	/** Path to the lock file used */
	lockPath: string;
}

export interface MaterializedPiSdkBundle {
	/** Unique ID for this materialization */
	materializeId: string;
	/** Space references that were composed */
	refs: SpaceRefString[];
	/** Resolved load order */
	spaceKeys: SpaceKey[];
	/** Environment hash (lock target envHash) */
	envHash: Sha256Integrity;
	/** Bundle root directory for pi-sdk */
	bundleRoot: string;
	/** When this was materialized */
	materializedAt: number;
	/** When this expires */
	expiresAt: number;
	/** Path to the lock file used */
	lockPath: string;
}

/**
 * Manages agent-spaces integration for control-plane.
 *
 * Responsibilities:
 * - Resolve space references via registry
 * - Maintain per-project lock files for reproducibility
 * - Materialize Claude plugins into cache
 * - Discover skills for session injection
 */
export class AgentSpacesService {
	private readonly config: AgentSpacesConfig;
	private readonly paths: PathResolver;
	private readonly materialized = new Map<string, MaterializedAgentSpaces>();
	private readonly piSdkBundles = new Map<string, MaterializedPiSdkBundle>();
	private cleanupInterval: NodeJS.Timeout | null = null;

	constructor(config?: Partial<AgentSpacesConfig>) {
		this.config = { ...defaultAgentSpacesConfig(), ...config };
		this.paths = new PathResolver({ aspHome: this.config.aspHome });
	}

	/**
	 * Start the service (cleanup interval).
	 */
	start(): void {
		// Clean up expired cached entries every 5 minutes
		this.cleanupInterval = setInterval(() => this.cleanupExpired(), 300000);
	}

	/**
	 * Stop the service.
	 */
	stop(): void {
		if (this.cleanupInterval) {
			clearInterval(this.cleanupInterval);
			this.cleanupInterval = null;
		}
	}

	/**
	 * Get or create a materialized space bundle for a project.
	 * If cached and not expired, returns cached version.
	 */
	async materializeForProject(project: ProjectConfig): Promise<MaterializedAgentSpaces | null> {
		// Ensure directories exist
		await this.ensureAspHome();

		// Get registry path
		const registryPath = this.config.registryPath ?? this.paths.repo;

		// Get refs from project (either from aspTarget or agentSpaces)
		const refs = await this.getRefsFromProject(project, registryPath);
		if (refs.length === 0) {
			return null;
		}

		// Check cache
		const cacheKey = this.getCacheKey(project.projectId, refs);
		const cached = this.materialized.get(cacheKey);
		if (cached && cached.expiresAt > Date.now() && !this.config.refresh) {
			log.info('agent-spaces.cache.hit', {
				message: 'Using cached materialization',
				data: { projectId: project.projectId, refs },
			});
			return cached;
		}

		log.info('agent-spaces.materialize.start', {
			message: `Materializing spaces: ${refs.join(', ')}`,
			data: { refs, projectId: project.projectId },
		});

		// Determine lock path and project path for asp_modules output
		const lockPath = this.getLockPath(project.projectId);
		const aspModulesProjectPath = project.aspTarget?.projectPath ?? project.rootDir;

		// Call the low-level helper from agent-spaces execution
		const result = await materializeFromRefs({
			targetName: project.projectId,
			refs,
			registryPath,
			aspHome: this.config.aspHome,
			lockPath,
			harness: 'claude-agent-sdk',
			fetchRegistry: this.config.fetchRegistry,
			refresh: this.config.refresh,
			projectPath: aspModulesProjectPath,
		});

		// Get target from lock for spaceKeys and envHash
		const target = result.lock.targets[project.projectId];
		if (!target) {
			throw new Error(`Agent spaces lock missing target: ${project.projectId}`);
		}

		// Map skills to AgentSpaceSkill format
		const skills: AgentSpaceSkill[] = result.skills.map((s: SkillMetadata) => ({
			name: s.name,
			sourcePath: s.sourcePath,
			pluginDir: s.pluginDir,
		}));

		const now = Date.now();
		const materialized: MaterializedAgentSpaces = {
			materializeId: randomUUID(),
			refs,
			spaceKeys: target.loadOrder,
			envHash: target.envHash,
			pluginDirs: result.pluginDirs,
			skills,
			materializedAt: now,
			expiresAt: now + this.config.materializeTtlMs,
			lockPath: result.lockPath,
		};

		// Cache result
		this.materialized.set(cacheKey, materialized);

		log.info('agent-spaces.materialize.complete', {
			message: `Materialized ${result.pluginDirs.length} plugin(s)`,
			data: {
				projectId: project.projectId,
				refs,
				plugins: result.pluginDirs.length,
				skills: skills.length,
				snapshotsCreated: result.snapshotsCreated,
				envHash: target.envHash,
			},
		});

		return materialized;
	}

	/**
	 * Get or create a pi-sdk bundle for a project.
	 * If cached and not expired, returns cached version.
	 */
	async materializePiSdkForProject(
		project: ProjectConfig,
	): Promise<MaterializedPiSdkBundle | null> {
		await this.ensureAspHome();

		const registryPath = this.config.registryPath ?? this.paths.repo;
		const refs = await this.getRefsFromProject(project, registryPath);
		if (refs.length === 0) {
			return null;
		}

		const cacheKey = this.getCacheKey(project.projectId, refs);
		const cached = this.piSdkBundles.get(cacheKey);
		if (cached && cached.expiresAt > Date.now() && !this.config.refresh) {
			log.info('agent-spaces.cache.hit', {
				message: 'Using cached pi-sdk materialization',
				data: { projectId: project.projectId, refs },
			});
			return cached;
		}

		log.info('agent-spaces.materialize.pi-sdk.start', {
			message: `Materializing pi-sdk bundle: ${refs.join(', ')}`,
			data: { refs, projectId: project.projectId },
		});

		const lockPath = this.getLockPath(project.projectId);
		const aspModulesProjectPath = project.aspTarget?.projectPath ?? project.rootDir;

		const result = await materializeFromRefs({
			targetName: project.projectId,
			refs,
			registryPath,
			aspHome: this.config.aspHome,
			lockPath,
			harness: 'pi-sdk',
			fetchRegistry: this.config.fetchRegistry,
			refresh: this.config.refresh,
			projectPath: aspModulesProjectPath,
		});

		const target = result.lock.targets[project.projectId];
		if (!target) {
			throw new Error(`Agent spaces lock missing target: ${project.projectId}`);
		}

		const now = Date.now();
		const materialized: MaterializedPiSdkBundle = {
			materializeId: randomUUID(),
			refs,
			spaceKeys: target.loadOrder,
			envHash: target.envHash,
			bundleRoot: result.materialization.outputPath,
			materializedAt: now,
			expiresAt: now + this.config.materializeTtlMs,
			lockPath: result.lockPath,
		};

		this.piSdkBundles.set(cacheKey, materialized);

		log.info('agent-spaces.materialize.pi-sdk.complete', {
			message: 'Materialized pi-sdk bundle',
			data: {
				projectId: project.projectId,
				refs,
				envHash: target.envHash,
				bundleRoot: materialized.bundleRoot,
			},
		});

		return materialized;
	}

	/**
	 * Get space refs from project config.
	 * Priority: aspTarget > agentSpaces > auto-detect from registry
	 */
	private async getRefsFromProject(
		project: ProjectConfig,
		registryPath: string,
	): Promise<SpaceRefString[]> {
		// Priority 1: aspTarget - load from asp-targets.toml
		if (project.aspTarget) {
			try {
				const refs = await this.loadRefsFromAspTarget(project.aspTarget);
				if (refs.length > 0) {
					log.info('agent-spaces.refs.from-asp-target', {
						message: `Loaded ${refs.length} refs from asp-targets.toml`,
						data: {
							projectId: project.projectId,
							aspTarget: project.aspTarget,
							refs,
						},
					});
					return refs;
				}
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				const isMissingTarget =
					message.includes('asp-targets.toml not found') || message.includes("Target '");
				const logFn = isMissingTarget ? log.warn : log.error;
				logFn('agent-spaces.asp-target.load-failed', {
					message: 'Failed to load refs from asp-targets.toml',
					data: { projectId: project.projectId, aspTarget: project.aspTarget },
					err: { message },
				});
				// Fall through to agentSpaces
			}
		}

		// Priority 2: agentSpaces array
		const rawSpaces = project.agentSpaces ?? [];
		const normalized = rawSpaces
			.map((space) => this.normalizeSpaceRef(space))
			.filter((space): space is SpaceRefString => Boolean(space));

		if (normalized.length > 0) {
			return normalized;
		}

		if (rawSpaces.length > 0) {
			log.warn('agent-spaces.refs.invalid', {
				message: 'All agent-spaces references were invalid',
				data: { projectId: project.projectId, refs: rawSpaces },
			});
			return [];
		}

		// Priority 3: Auto-detect from registry
		if (this.hasSpace(project.projectId, registryPath)) {
			return [`space:${project.projectId}@stable`];
		}

		return [];
	}

	/**
	 * Load space refs from an asp-targets.toml target.
	 */
	private async loadRefsFromAspTarget(aspTarget: { projectPath: string; target: string }): Promise<
		SpaceRefString[]
	> {
		const targetsPath = join(aspTarget.projectPath, 'asp-targets.toml');

		if (!existsSync(targetsPath)) {
			throw new Error(`asp-targets.toml not found at ${targetsPath}`);
		}

		const manifest = await readTargetsToml(targetsPath);
		const targetDef = manifest.targets[aspTarget.target];

		if (!targetDef) {
			throw new Error(`Target '${aspTarget.target}' not found in ${targetsPath}`);
		}

		return (targetDef.compose ?? []) as SpaceRefString[];
	}

	private normalizeSpaceRef(raw: string): SpaceRefString | null {
		const trimmed = raw.trim();
		if (!trimmed) return null;

		let ref = trimmed;
		if (!ref.startsWith('space:')) {
			ref = `space:${ref}`;
		}
		if (!ref.includes('@')) {
			ref = `${ref}@stable`;
		}

		try {
			parseSpaceRef(ref);
		} catch (err) {
			log.warn('agent-spaces.ref.invalid', {
				message: 'Invalid agent-spaces reference',
				data: { ref },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return null;
		}

		return ref as SpaceRefString;
	}

	private hasSpace(spaceId: string, registryPath: string): boolean {
		const spaceDir = join(registryPath, 'spaces', spaceId);
		return existsSync(spaceDir);
	}

	private getCacheKey(projectId: ProjectId, refs: SpaceRefString[]): string {
		return `${projectId}:${refs.join(',')}`;
	}

	private getLockPath(projectId: ProjectId): string {
		return join(this.config.lockDir, projectId, 'asp-lock.json');
	}

	/**
	 * Ensure ASP_HOME directories exist.
	 */
	private async ensureAspHome(): Promise<void> {
		await Promise.all([
			ensureDir(this.paths.repo),
			ensureDir(this.paths.snapshots),
			ensureDir(this.paths.cache),
			ensureDir(this.paths.temp),
			ensureDir(this.config.lockDir),
		]);
	}

	/**
	 * Clean up expired cached entries.
	 */
	private cleanupExpired(): void {
		const now = Date.now();
		const expired: string[] = [];
		const expiredPi: string[] = [];

		for (const [key, value] of this.materialized) {
			if (value.expiresAt < now) {
				expired.push(key);
			}
		}

		for (const key of expired) {
			this.materialized.delete(key);
		}

		for (const [key, value] of this.piSdkBundles) {
			if (value.expiresAt < now) {
				expiredPi.push(key);
			}
		}

		for (const key of expiredPi) {
			this.piSdkBundles.delete(key);
		}
	}
}

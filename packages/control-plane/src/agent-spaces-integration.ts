/**
 * Agent Spaces Integration (v2)
 *
 * Provides integration between control-plane and @agent-spaces v2 for
 * composable space management and Claude plugin materialization.
 *
 * Projects own the agentSpaces array which lists the spaces to merge at runtime.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import {
	parseLockJson,
	parseSpaceRef,
	resolveSpaceManifest,
	serializeLockJson,
	type CommitSha,
	type LockFile,
	type Sha256Integrity,
	type SpaceId,
	type SpaceKey,
	type SpaceManifest,
	type SpaceRefString,
} from '@lherron/agent-spaces/core';
import { fetch as gitFetch } from '@lherron/agent-spaces/git';
import {
	linkInstructionsFile,
	materializeSpace,
	type MaterializeInput,
} from '@lherron/agent-spaces/materializer';
import {
	computeClosure,
	DEV_COMMIT_MARKER,
	DEV_INTEGRITY,
	generateLockFileForTarget,
	type ClosureResult,
} from '@lherron/agent-spaces/resolver';
import {
	PathResolver,
	createSnapshot,
	ensureDir,
	snapshotExists,
} from '@lherron/agent-spaces/store';

const log = createLogger({ component: 'control-plane' });

export interface AgentSpacesConfig {
	/** ASP_HOME directory for agent-spaces v2. */
	aspHome: string;
	/** Registry git repo path override (defaults to <aspHome>/repo). */
	registryPath?: string;
	/** Directory for storing per-project agent-spaces lock files. */
	lockDir: string;
	/** How long to keep cached materializations in memory (ms). Default: 1 hour */
	materializeTtlMs: number;
	/** Whether to fetch registry updates when resolving (default: true). */
	fetchRegistry: boolean;
	/** Force re-materialization even if cached (default: false). */
	refresh: boolean;
}

export function defaultAgentSpacesConfig(): AgentSpacesConfig {
	const aspHome = process.env.ASP_HOME || process.env.ASP_ROOT_DIR || join(homedir(), '.asp');
	const stateDir = process.env.CP_STATE_DIR || join(homedir(), '.control-plane', 'state');
	return {
		aspHome,
		registryPath: process.env.ASP_REGISTRY_PATH || process.env.CP_AGENT_SPACES_REGISTRY_PATH,
		lockDir: process.env.CP_AGENT_SPACES_LOCK_DIR || join(stateDir, 'agent-spaces'),
		materializeTtlMs: Number(process.env.CP_SPACES_MATERIALIZE_TTL_MS) || 3600000,
		fetchRegistry: process.env.CP_AGENT_SPACES_FETCH_REGISTRY !== '0',
		refresh: process.env.CP_AGENT_SPACES_REFRESH === '1',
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
		await this.ensureAspHome();
		const registryPath = await this.ensureRegistry();
		const refs = this.getAgentSpacesFromProject(project, registryPath);
		if (refs.length === 0) {
			return null;
		}

		const cacheKey = this.getCacheKey(project.projectId, refs);
		const cached = this.materialized.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			const lockSummary = await this.loadLockSummary(project.projectId, refs);
			if (!lockSummary || lockSummary.envHash === cached.envHash) {
				return cached;
			}
		}

		log.info('agent-spaces.materialize.start', {
			message: `Materializing spaces: ${refs.join(', ')}`,
			data: { refs, projectId: project.projectId },
		});

		const lockInfo = await this.loadLock(project.projectId, refs);
		const pinnedSpaces = lockInfo?.pinnedSpaces;
		if (lockInfo) {
			log.info('agent-spaces.lock.loaded', {
				message: 'Loaded agent-spaces lock file',
				data: { lockPath: lockInfo.lockPath, projectId: project.projectId },
			});
		}

		const closure = await computeClosure(refs, { cwd: registryPath, pinnedSpaces });

		const lock = await generateLockFileForTarget(project.projectId, refs, closure, {
			cwd: registryPath,
			registry: { type: 'git', url: registryPath },
		});

		const target = lock.targets[project.projectId];
		if (!target) {
			throw new Error(`Agent spaces lock missing target: ${project.projectId}`);
		}

		const lockPath = await this.writeLock(project.projectId, lock);
		await this.populateSnapshots(lock, registryPath);

		const pluginDirs = await this.materializePlugins(project.projectId, lock, closure, registryPath);
		const skills = await this.collectSkills(pluginDirs);

		const now = Date.now();
		const result: MaterializedAgentSpaces = {
			materializeId: randomUUID(),
			refs,
			spaceKeys: target.loadOrder,
			envHash: target.envHash,
			pluginDirs,
			skills,
			materializedAt: now,
			expiresAt: now + this.config.materializeTtlMs,
			lockPath,
		};

		this.materialized.set(cacheKey, result);

		log.info('agent-spaces.materialize.complete', {
			message: `Materialized ${pluginDirs.length} plugin(s)`,
			data: {
				projectId: project.projectId,
				refs,
				plugins: pluginDirs.length,
				skills: skills.length,
				envHash: target.envHash,
			},
		});

		return result;
	}

	/**
	 * Materialize spaces into plugin cache directories.
	 */
	private async materializePlugins(
		targetName: string,
		lock: LockFile,
		closure: ClosureResult,
		registryPath: string,
	): Promise<string[]> {
		const target = lock.targets[targetName];
		if (!target) {
			throw new Error(`Agent spaces lock missing target: ${targetName}`);
		}

		const pluginDirs: string[] = [];
		for (const spaceKey of target.loadOrder) {
			const entry = lock.spaces[spaceKey];
			if (!entry) {
				log.warn('agent-spaces.lock.missing-space', {
					message: 'Lock file missing space entry',
					data: { spaceKey, target: targetName },
				});
				continue;
			}

			const resolved = closure.spaces.get(spaceKey);
			const manifest = resolved?.manifest ?? this.buildFallbackManifest(entry);

			const supports = manifest.harness?.supports;
			if (supports && !supports.includes('claude')) {
				continue;
			}

			const resolvedManifest = resolveSpaceManifest(manifest);
			const isDev = entry.commit === DEV_COMMIT_MARKER || entry.integrity === DEV_INTEGRITY;
			const snapshotPath = isDev
				? join(registryPath, 'spaces', entry.id)
				: this.paths.snapshot(entry.integrity);
			const input: MaterializeInput = {
				spaceKey,
				manifest: resolvedManifest,
				integrity: entry.integrity,
				snapshotPath,
			};

			const materialized = await materializeSpace(input, {
				paths: this.paths,
				force: this.config.refresh,
			});

			const claudeInstructions = join(materialized.pluginPath, 'CLAUDE.md');
			if (!existsSync(claudeInstructions)) {
				await linkInstructionsFile(snapshotPath, materialized.pluginPath, 'claude', {
					forceCopy: isDev,
				});
			}

			const pluginManifest = join(materialized.pluginPath, '.claude-plugin', 'plugin.json');
			try {
				await stat(pluginManifest);
				pluginDirs.push(materialized.pluginPath);
			} catch (err) {
				log.warn('agent-spaces.plugin-manifest-missing', {
					message: 'Plugin manifest missing after materialization',
					data: { spaceKey, pluginManifest },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
			}
		}

		return pluginDirs;
	}

	/**
	 * Discover skill files from plugin directories.
	 */
	private async collectSkills(pluginDirs: string[]): Promise<AgentSpaceSkill[]> {
		const skills: AgentSpaceSkill[] = [];

		for (const pluginDir of pluginDirs) {
			const skillsDir = join(pluginDir, 'skills');
			if (!existsSync(skillsDir)) continue;

			const files = await this.findSkillFiles(skillsDir);
			files.sort();

			for (const file of files) {
				const name = this.getSkillName(skillsDir, pluginDir, file);
				skills.push({ name, sourcePath: file, pluginDir });
			}
		}

		return skills;
	}

	/**
	 * Recursively find SKILL.md files under a skills directory.
	 */
	private async findSkillFiles(rootDir: string): Promise<string[]> {
		const results: string[] = [];
		const entries = await readdir(rootDir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = join(rootDir, entry.name);
			if (entry.isDirectory()) {
				const nested = await this.findSkillFiles(fullPath);
				results.push(...nested);
				continue;
			}
			if (entry.isFile() && entry.name === 'SKILL.md') {
				results.push(fullPath);
			}
		}
		return results;
	}

	private getSkillName(skillsDir: string, pluginDir: string, filePath: string): string {
		const rel = relative(skillsDir, filePath).split(sep).join('/');
		if (rel === 'SKILL.md') {
			return basename(pluginDir);
		}
		if (rel.endsWith('/SKILL.md')) {
			return rel.slice(0, -'/SKILL.md'.length);
		}
		return rel.replace(/SKILL\.md$/, '').replace(/\/$/, '');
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
	 * Ensure registry repo is available and optionally fetch updates.
	 */
	private async ensureRegistry(): Promise<string> {
		const registryPath = this.config.registryPath ?? this.paths.repo;
		if (this.config.fetchRegistry) {
			try {
				await gitFetch('origin', { cwd: registryPath, all: true });
			} catch {
				// Repository may not exist yet, that's ok
			}
		}
		return registryPath;
	}

	/**
	 * Get normalized space references from a project.
	 */
	private getAgentSpacesFromProject(project: ProjectConfig, registryPath: string): SpaceRefString[] {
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

		if (this.hasSpace(project.projectId, registryPath)) {
			return [`space:${project.projectId}@stable`];
		}

		return [];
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

	private async loadLockSummary(
		projectId: ProjectId,
		refs: SpaceRefString[],
	): Promise<{ envHash: Sha256Integrity } | null> {
		const lock = await this.readLock(projectId);
		if (!lock) return null;
		const target = lock.targets[projectId];
		if (!target) return null;
		if (!this.composeMatches(target.compose, refs)) return null;
		return { envHash: target.envHash };
	}

	private async loadLock(
		projectId: ProjectId,
		refs: SpaceRefString[],
	): Promise<{ lock: LockFile; lockPath: string; pinnedSpaces: Map<SpaceId, CommitSha> } | null> {
		const lock = await this.readLock(projectId);
		if (!lock) return null;
		const target = lock.targets[projectId];
		if (!target || !this.composeMatches(target.compose, refs)) {
			return null;
		}

		const pinnedSpaces = new Map<SpaceId, CommitSha>();
		const spaceEntries = Object.values(lock.spaces) as Array<LockFile['spaces'][SpaceKey]>;
		for (const entry of spaceEntries) {
			pinnedSpaces.set(entry.id, entry.commit);
		}

		return { lock, lockPath: this.getLockPath(projectId), pinnedSpaces };
	}

	private async readLock(projectId: ProjectId): Promise<LockFile | null> {
		const lockPath = this.getLockPath(projectId);
		if (!existsSync(lockPath)) return null;
		try {
			const content = await readFile(lockPath, 'utf8');
			return parseLockJson(content, lockPath);
		} catch (err) {
			log.warn('agent-spaces.lock.read-failed', {
				message: 'Failed to read agent-spaces lock file',
				data: { projectId, lockPath },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return null;
		}
	}

	private async writeLock(projectId: ProjectId, lock: LockFile): Promise<string> {
		const lockPath = this.getLockPath(projectId);
		await ensureDir(this.config.lockDir);
		await mkdir(join(this.config.lockDir, projectId), { recursive: true });
		await writeFile(lockPath, serializeLockJson(lock));
		return lockPath;
	}

	private async populateSnapshots(lock: LockFile, registryPath: string): Promise<void> {
		const spaceEntries = Object.values(lock.spaces) as Array<LockFile['spaces'][SpaceKey]>;
		for (const entry of spaceEntries) {
			if (entry.commit === DEV_COMMIT_MARKER || entry.integrity === DEV_INTEGRITY) {
				continue;
			}
			const exists = await snapshotExists(entry.integrity, {
				paths: this.paths,
				cwd: registryPath,
			});
			if (exists) continue;
			await createSnapshot(entry.id, entry.commit, { paths: this.paths, cwd: registryPath });
		}
	}

	private buildFallbackManifest(entry: { id: SpaceId; plugin: { name: string; version?: string } }): SpaceManifest {
		return {
			schema: 1,
			id: entry.id,
			version: entry.plugin.version,
			plugin: {
				name: entry.plugin.name,
				version: entry.plugin.version,
			},
		};
	}

	private composeMatches(a: SpaceRefString[], b: SpaceRefString[]): boolean {
		if (a.length !== b.length) return false;
		return a.every((ref, i) => ref === b[i]);
	}

	/**
	 * Clean up expired cached entries.
	 */
	private cleanupExpired(): void {
		const now = Date.now();
		const expired: string[] = [];

		for (const [key, value] of this.materialized) {
			if (value.expiresAt < now) {
				expired.push(key);
			}
		}

		for (const key of expired) {
			this.materialized.delete(key);
		}
	}
}

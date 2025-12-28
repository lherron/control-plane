/**
 * Agent Spaces Integration
 *
 * Provides integration between control-plane and @lherron/agent-spaces
 * for composable space management.
 *
 * Projects own the agentSpaces array which lists the spaces to merge at runtime.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { rm, mkdir } from 'node:fs/promises';
import { Catalog, SpaceStore, Materializer, type MaterializeManifest } from '@lherron/agent-spaces';
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

export interface AgentSpacesConfig {
	/** Catalog root directory. Default: ~/.asp/catalog */
	catalogDir: string;
	/** Spaces root directory. Default: ~/.asp/spaces */
	spacesDir: string;
	/** Temp directory for materialized spaces. Default: /tmp/rex-spaces */
	tempDir: string;
	/** How long to keep materialized spaces (ms). Default: 1 hour */
	materializeTtlMs: number;
}

export function defaultAgentSpacesConfig(): AgentSpacesConfig {
	const aspRoot = process.env.ASP_ROOT_DIR || join(homedir(), '.asp');
	return {
		catalogDir: process.env.ASP_CATALOG_DIR || join(aspRoot, 'catalog'),
		spacesDir: process.env.ASP_SPACES_DIR || join(aspRoot, 'spaces'),
		tempDir: process.env.REX_SPACES_TEMP_DIR || join('/tmp', 'rex-spaces'),
		materializeTtlMs: Number(process.env.REX_SPACES_MATERIALIZE_TTL_MS) || 3600000, // 1 hour
	};
}

export interface MaterializedSpace {
	/** Unique ID for this materialization */
	materializeId: string;
	/** Space names that were merged */
	spaces: string[];
	/** Output directory path */
	outputDir: string;
	/** Manifest from materialization */
	manifest: MaterializeManifest;
	/** When this was materialized */
	materializedAt: number;
	/** When this expires */
	expiresAt: number;
}

/**
 * Manages agent-spaces integration for control-plane.
 *
 * Responsibilities:
 * - Load spaces from ~/.asp/spaces/
 * - Compose and materialize spaces for bindings
 * - Cache materialized spaces with TTL
 * - Clean up expired materializations
 */
export class AgentSpacesService {
	private readonly catalog: Catalog;
	private readonly materializer: Materializer;
	private readonly config: AgentSpacesConfig;
	private readonly materialized = new Map<string, MaterializedSpace>();
	private cleanupInterval: NodeJS.Timeout | null = null;

	constructor(config?: Partial<AgentSpacesConfig>) {
		this.config = { ...defaultAgentSpacesConfig(), ...config };
		this.catalog = new Catalog({ rootDir: this.config.catalogDir });
		this.materializer = new Materializer({ catalog: this.catalog });
	}

	/**
	 * Start the service (cleanup interval).
	 */
	start(): void {
		// Clean up expired materializations every 5 minutes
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
	 * Check if a space exists in the catalog.
	 */
	hasSpace(spaceName: string): boolean {
		const spaceDir = join(this.config.spacesDir, spaceName);
		return existsSync(spaceDir);
	}

	/**
	 * Load a space from the catalog.
	 */
	async loadSpace(spaceName: string): Promise<SpaceStore> {
		const spaceDir = join(this.config.spacesDir, spaceName);
		if (!existsSync(spaceDir)) {
			throw new Error(`Space not found: ${spaceName} (expected at ${spaceDir})`);
		}

		const store = new SpaceStore({
			name: spaceName,
			rootDir: spaceDir,
			catalog: this.catalog,
		});
		await store.load();
		return store;
	}

	/**
	 * Get or create a materialized space for a project.
	 * If the spaces are already materialized and not expired, returns cached version.
	 */
	async materializeForProject(project: ProjectConfig): Promise<MaterializedSpace | null> {
		const spaceNames = this.getAgentSpacesFromProject(project);
		if (spaceNames.length === 0) {
			return null; // Project has no agentSpaces configured
		}

		// Check cache
		const cacheKey = spaceNames.join(',');
		const cached = this.materialized.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return cached;
		}

		// Materialize
		return this.materializeSpaces(spaceNames);
	}

	/**
	 * Materialize one or more spaces to a temp directory.
	 * Results are cached with TTL.
	 */
	async materializeSpaces(spaceNames: string[]): Promise<MaterializedSpace> {
		const cacheKey = spaceNames.join(',');

		// Check cache first
		const cached = this.materialized.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return cached;
		}

		log.info('agent-spaces.materialize.start', {
			message: `Materializing spaces: ${spaceNames.join(', ')}`,
			data: { spaces: spaceNames },
		});

		// Load all spaces
		const stores: SpaceStore[] = [];
		for (const name of spaceNames) {
			try {
				const store = await this.loadSpace(name);
				stores.push(store);
			} catch (error) {
				log.error('agent-spaces.load.failed', {
					message: `Failed to load space: ${name}`,
					err: {
						message: error instanceof Error ? error.message : String(error),
					},
				});
				throw error;
			}
		}

		// Create output directory
		const materializeId = randomUUID();
		const outputDir = join(this.config.tempDir, materializeId);
		await mkdir(outputDir, { recursive: true });

		// Materialize
		const manifest = await this.materializer.materialize(stores, {
			outputDir,
			format: 'plugin',
			clean: true,
		});

		const now = Date.now();
		const result: MaterializedSpace = {
			materializeId,
			spaces: spaceNames,
			outputDir,
			manifest,
			materializedAt: now,
			expiresAt: now + this.config.materializeTtlMs,
		};

		// Cache
		this.materialized.set(cacheKey, result);

		log.info('agent-spaces.materialize.complete', {
			message: `Materialized ${stores.length} spaces to ${outputDir}`,
			data: {
				spaces: spaceNames,
				outputDir,
				skills: manifest.skills.length,
				hooks: manifest.hooks.length,
				tools: manifest.tools.length,
				commands: manifest.commands.length,
			},
		});

		return result;
	}

	/**
	 * Get agent space names from a project.
	 * Returns the agentSpaces array if present, or tries to use projectId as a space name.
	 */
	private getAgentSpacesFromProject(project: ProjectConfig): string[] {
		if (project.agentSpaces && project.agentSpaces.length > 0) {
			return project.agentSpaces;
		}
		// Fallback: try to use projectId as space name if it exists in catalog
		if (this.hasSpace(project.projectId)) {
			return [project.projectId];
		}
		return [];
	}

	/**
	 * Clean up expired materializations.
	 */
	private async cleanupExpired(): Promise<void> {
		const now = Date.now();
		const expired: string[] = [];

		for (const [key, value] of this.materialized) {
			if (value.expiresAt < now) {
				expired.push(key);
			}
		}

		for (const key of expired) {
			const value = this.materialized.get(key);
			if (value) {
				try {
					await rm(value.outputDir, { recursive: true, force: true });
					log.info('agent-spaces.cleanup', {
						message: `Cleaned up expired materialization: ${key}`,
						data: { spaces: value.spaces, outputDir: value.outputDir },
					});
				} catch (error) {
					log.warn('agent-spaces.cleanup.failed', {
						message: `Failed to cleanup: ${value.outputDir}`,
						err: {
							message: error instanceof Error ? error.message : String(error),
						},
					});
				}
				this.materialized.delete(key);
			}
		}
	}

	/**
	 * Get the catalog instance.
	 */
	getCatalog(): Catalog {
		return this.catalog;
	}

	/**
	 * Get config.
	 */
	getConfig(): AgentSpacesConfig {
		return this.config;
	}
}

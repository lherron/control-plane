/**
 * Shim loader for external content repos.
 *
 * Loads a SidecarShim at control-plane startup. The shim provides
 * rex-only content (personas, skills, hooks, tools) that is applied
 * only to rex project runs.
 *
 * Configuration:
 * - CP_REX_SHIM_PATH: Absolute path to shim module (for local dev)
 * - CP_REX_SHIM_PACKAGE: Package name to import (e.g., @lherron/rex-shim)
 * - CP_REX_SHIM_STUB: Set to "1" to use stub shim (for dev without external shim)
 * - CP_REX_PROJECT_ID: Project ID that triggers shim (default: "rex")
 */

import type { ShimContext, SidecarShim } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

/** Cached shim instance (singleton per process). */
let cachedShim: SidecarShim | null = null;

/** Whether the shim has been initialized. */
let shimInitialized = false;

/**
 * Stub shim for development when no external shim is available.
 * Returns empty results for all requests.
 */
export const stubShim: SidecarShim = {
	name: 'stub',
	version: '0.0.0',

	async init(_ctx: ShimContext): Promise<void> {
		log.warn('Using stub shim - no external content will be loaded');
	},

	async resolveProject(_req): Promise<Record<string, never>> {
		return {};
	},

	async dispose(): Promise<void> {
		// No-op
	},
};

/**
 * Get the project ID that triggers shim loading.
 * Default: "rex"
 */
export function getShimProjectId(): string {
	return process.env.CP_REX_PROJECT_ID || 'rex';
}

/**
 * Check if shim should be used for the given project.
 */
export function shouldUseShim(projectId: string): boolean {
	return projectId === getShimProjectId();
}

/**
 * Load the shim module from configured path or package.
 *
 * Resolution order:
 * 1. CP_REX_SHIM_STUB=1 → use stub shim
 * 2. CP_REX_SHIM_PATH → load from absolute path
 * 3. CP_REX_SHIM_PACKAGE → import package
 * 4. Hard-fail if none configured
 */
async function loadShimModule(): Promise<SidecarShim> {
	// Check for stub mode first
	if (process.env.CP_REX_SHIM_STUB === '1') {
		log.info('shim.stub_enabled', { message: 'Stub shim enabled via CP_REX_SHIM_STUB=1' });
		return stubShim;
	}

	const shimPath = process.env.CP_REX_SHIM_PATH;
	const shimPackage = process.env.CP_REX_SHIM_PACKAGE;

	if (!shimPath && !shimPackage) {
		throw new Error(
			'No shim configured. Set CP_REX_SHIM_PATH (absolute path) or CP_REX_SHIM_PACKAGE (package name), ' +
				'or use CP_REX_SHIM_STUB=1 for development without external shim.',
		);
	}

	let shim: SidecarShim;

	if (shimPath) {
		log.info('shim.loading_from_path', {
			message: `Loading shim from path: ${shimPath}`,
			data: { shimPath },
		});
		try {
			const module = await import(shimPath);
			shim = module.default || module;
		} catch (err) {
			throw new Error(`Failed to load shim from path "${shimPath}": ${err}`);
		}
	} else {
		log.info('shim.loading_from_package', {
			message: `Loading shim from package: ${shimPackage}`,
			data: { shimPackage },
		});
		try {
			const module = await import(shimPackage!);
			shim = module.default || module;
		} catch (err) {
			throw new Error(`Failed to load shim package "${shimPackage}": ${err}`);
		}
	}

	// Validate shim has required name attribute
	if (!shim.name || typeof shim.name !== 'string') {
		throw new Error('Invalid shim: missing required "name" attribute');
	}

	if (typeof shim.resolveProject !== 'function') {
		throw new Error('Invalid shim: missing required "resolveProject" method');
	}

	log.info('shim.loaded', {
		message: `Shim loaded: ${shim.name}`,
		data: { name: shim.name, version: shim.version },
	});
	return shim;
}

/**
 * Load and initialize the shim.
 *
 * This should be called once at control-plane startup.
 * Failure to load the shim is a hard error.
 */
export async function loadShim(ctx: ShimContext): Promise<SidecarShim> {
	if (cachedShim && shimInitialized) {
		return cachedShim;
	}

	const shim = await loadShimModule();

	// Initialize if the shim has an init method
	if (shim.init) {
		log.debug('shim.initializing', {
			message: `Initializing shim: ${shim.name}`,
			data: { name: shim.name },
		});
		await shim.init(ctx);
	}

	cachedShim = shim;
	shimInitialized = true;

	return shim;
}

/**
 * Get the cached shim instance.
 * Returns null if shim has not been loaded yet.
 */
export function getShim(): SidecarShim | null {
	return cachedShim;
}

/**
 * Dispose of the shim and clear the cache.
 * Called during control-plane shutdown.
 */
export async function disposeShim(): Promise<void> {
	if (cachedShim?.dispose) {
		log.debug('shim.disposing', {
			message: `Disposing shim: ${cachedShim.name}`,
			data: { name: cachedShim.name },
		});
		await cachedShim.dispose();
	}
	cachedShim = null;
	shimInitialized = false;
}

/**
 * Reset the shim cache (for testing).
 */
export function resetShimCache(): void {
	cachedShim = null;
	shimInitialized = false;
}

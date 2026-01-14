import os from 'node:os';
import { join } from 'node:path';

export interface ControlPlaneConfig {
	host: string;
	port: number;
	stateDir: string;
	stateDbPath?: string;
	stateStorage: StateStorageMode;
	authToken: string;
	ledgerSize: number;
	permissionTimeoutMs: number;
	debug: boolean;
	runHistoryEnabled: boolean;
	runHistoryMaxRuns: number;
	wrkqBin: string;
	wrkqadmBin: string;
	wrkqDbPath?: string;
	// Ghostty terminal API configuration
	ghosttyApiPort: number;
	ghosttyApiHost: string;
	// Agent Spaces configuration (always enabled)
	agentSpaces: {
		/** Spaces home directory. Reads CP_SPACES_HOME or ASP_HOME. Default: ~/.asp */
		aspHome: string;
		/** Registry git repo path override (defaults to <aspHome>/repo). */
		registryPath?: string;
		/** Directory for storing per-project spaces lock files. */
		lockDir: string;
		/** How long to keep materialized spaces (ms). Default: 1 hour */
		materializeTtlMs: number;
		/** Whether to fetch registry updates when resolving (default: true). */
		fetchRegistry: boolean;
		/** Force re-materialization even if cached (default: false). */
		refresh: boolean;
	};
}

export type StateStorageMode = 'auto' | 'sqlite' | 'files';

function normalizeStateStorage(input?: string): StateStorageMode {
	switch ((input ?? 'sqlite').toLowerCase()) {
		case 'sqlite':
			return 'sqlite';
		case 'files':
			return 'files';
		case 'auto':
			return 'auto';
		default:
			return 'sqlite';
	}
}

export function loadConfig(): ControlPlaneConfig {
	const host = process.env.CP_HOST || '127.0.0.1';
	const port = Number.parseInt(process.env.CP_PORT || '18420', 10);
	const stateDir = process.env.CP_STATE_DIR || join(os.homedir(), '.control-plane', 'state');
	const stateDbPath = process.env.CP_STATE_DB_PATH || undefined;
	const stateStorage = normalizeStateStorage(process.env.CP_STATE_STORAGE);
	const authToken = process.env.CP_TOKEN || 'dev';
	const ledgerSize = Number.parseInt(process.env.CP_LEDGER_SIZE || '2000', 10);
	const permissionTimeoutMs =
		Number.parseInt(process.env.CP_PERMISSION_TIMEOUT_MS || '', 10) || 10 * 60 * 1000;
	const debug = process.env.CP_DEBUG === '1';
	const runHistoryEnabled = process.env.CP_RUN_HISTORY_ENABLED !== '0';
	const runHistoryMaxRuns = Number.parseInt(process.env.CP_RUN_HISTORY_MAX_RUNS || '5000', 10);
	const wrkqBin = process.env.WRKQ_BIN || 'wrkq';
	const wrkqadmBin = process.env.WRKQADM_BIN || 'wrkqadm';
	const wrkqDbPath = process.env.CP_WRKQ_DB_PATH || process.env.WRKQ_DB_PATH;

	// Ghostty terminal API configuration
	const ghosttyApiPort = Number.parseInt(process.env.GHOSTTY_API_PORT || '19999', 10);
	const ghosttyApiHost = process.env.GHOSTTY_API_HOST || '127.0.0.1';

	// Agent Spaces configuration - CP_SPACES_HOME preferred, ASP_HOME for compat
	const aspHome = process.env.CP_SPACES_HOME || process.env.ASP_HOME || join(os.homedir(), '.asp');
	const agentSpacesRegistryPath =
		process.env.CP_SPACES_REGISTRY_PATH || process.env.ASP_REGISTRY_PATH;
	const agentSpaces = {
		aspHome,
		registryPath: agentSpacesRegistryPath || undefined,
		lockDir: process.env.CP_SPACES_LOCK_DIR || join(stateDir, 'spaces'),
		materializeTtlMs: Number(process.env.CP_SPACES_MATERIALIZE_TTL_MS) || 3600000, // 1 hour
		fetchRegistry: process.env.CP_SPACES_FETCH_REGISTRY !== '0',
		refresh: process.env.CP_SPACES_REFRESH === '1',
	};

	return {
		host,
		port,
		stateDir,
		stateDbPath,
		stateStorage,
		authToken,
		ledgerSize,
		permissionTimeoutMs,
		debug,
		runHistoryEnabled,
		runHistoryMaxRuns,
		wrkqBin,
		wrkqadmBin,
		wrkqDbPath,
		ghosttyApiPort,
		ghosttyApiHost,
		agentSpaces,
	};
}

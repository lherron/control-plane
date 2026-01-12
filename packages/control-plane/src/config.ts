import os from 'node:os';
import { join } from 'node:path';

export interface ControlPlaneConfig {
	host: string;
	port: number;
	stateDir: string;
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
	// Agent Spaces configuration
	agentSpaces: {
		/** Enable agent-spaces integration for composable expertise modules. */
		enabled: boolean;
		/** ASP_HOME directory for agent-spaces v2. Default: ~/.asp */
		aspHome: string;
		/** Registry git repo path override (defaults to <aspHome>/repo). */
		registryPath?: string;
		/** Directory for storing per-project agent-spaces lock files. */
		lockDir: string;
		/** How long to keep materialized spaces (ms). Default: 1 hour */
		materializeTtlMs: number;
		/** Whether to fetch registry updates when resolving (default: true). */
		fetchRegistry: boolean;
		/** Force re-materialization even if cached (default: false). */
		refresh: boolean;
	};
}

export function loadConfig(): ControlPlaneConfig {
	const host = process.env.CP_HOST || '127.0.0.1';
	const port = Number.parseInt(process.env.CP_PORT || '18420', 10);
	const stateDir = process.env.CP_STATE_DIR || join(os.homedir(), '.control-plane', 'state');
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

	// Agent Spaces configuration - shared with asp CLI
	const aspHome = process.env.ASP_HOME || process.env.ASP_ROOT_DIR || join(os.homedir(), '.asp');
	const agentSpacesRegistryPath =
		process.env.ASP_REGISTRY_PATH || process.env.CP_AGENT_SPACES_REGISTRY_PATH;
	const agentSpaces = {
		enabled: process.env.CP_AGENT_SPACES_ENABLED === '1',
		aspHome,
		registryPath: agentSpacesRegistryPath || undefined,
		lockDir:
			process.env.CP_AGENT_SPACES_LOCK_DIR || join(stateDir, 'agent-spaces'),
		materializeTtlMs: Number(process.env.CP_SPACES_MATERIALIZE_TTL_MS) || 3600000, // 1 hour
		fetchRegistry: process.env.CP_AGENT_SPACES_FETCH_REGISTRY !== '0',
		refresh: process.env.CP_AGENT_SPACES_REFRESH === '1',
	};

	return {
		host,
		port,
		stateDir,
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

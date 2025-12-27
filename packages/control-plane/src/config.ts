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
	// Agent Spaces configuration
	agentSpaces: {
		/** Enable agent-spaces integration. Default: false (use legacy ProjectConfig.code) */
		enabled: boolean;
		/** Catalog root directory. Default: ~/.asp/catalog */
		catalogDir: string;
		/** Spaces root directory. Default: ~/.asp/spaces */
		spacesDir: string;
		/** Temp directory for materialized spaces. Default: /tmp/rex-spaces */
		tempDir: string;
		/** How long to keep materialized spaces (ms). Default: 1 hour */
		materializeTtlMs: number;
	};
}

export function loadConfig(): ControlPlaneConfig {
	const host = process.env.REX_CP_HOST || '127.0.0.1';
	const port = Number.parseInt(process.env.REX_CP_PORT || '7420', 10);
	const stateDir = process.env.REX_STATE_DIR || join(os.homedir(), '.rex', 'state');
	const authToken = process.env.REX_TOKEN || 'dev';
	const ledgerSize = Number.parseInt(process.env.REX_LEDGER_SIZE || '2000', 10);
	const permissionTimeoutMs =
		Number.parseInt(process.env.REX_PERMISSION_TIMEOUT_MS || '', 10) || 10 * 60 * 1000;
	const debug = process.env.REX_DEBUG === '1';
	const runHistoryEnabled = process.env.REX_RUN_HISTORY_ENABLED !== '0';
	const runHistoryMaxRuns = Number.parseInt(process.env.REX_RUN_HISTORY_MAX_RUNS || '5000', 10);

	// Agent Spaces configuration - shared with asp CLI
	const aspRoot = process.env.ASP_ROOT_DIR || join(os.homedir(), '.asp');
	const agentSpaces = {
		enabled: process.env.REX_AGENT_SPACES_ENABLED === '1',
		catalogDir: process.env.ASP_CATALOG_DIR || join(aspRoot, 'catalog'),
		spacesDir: process.env.ASP_SPACES_DIR || join(aspRoot, 'spaces'),
		tempDir: process.env.REX_SPACES_TEMP_DIR || join('/tmp', 'rex-spaces'),
		materializeTtlMs: Number(process.env.REX_SPACES_MATERIALIZE_TTL_MS) || 3600000, // 1 hour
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
		agentSpaces,
	};
}

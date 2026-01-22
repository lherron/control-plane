import os from 'node:os';
import { join } from 'node:path';

const warnedLegacyEnv = new Set<string>();

const warnLegacyEnv = (legacyKey: string, preferredKey: string) => {
	if (warnedLegacyEnv.has(legacyKey)) return;
	warnedLegacyEnv.add(legacyKey);
	console.warn(`[config] ${legacyKey} is deprecated; use ${preferredKey} instead.`);
};

export interface ControlPlaneConfig {
	host: string;
	port: number;
	stateDir: string;
	stateDbPath?: string;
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
	};
	// EventHub buffer configuration
	eventHubMaxEventsPerSpace: number;
	eventHubMaxEventAgeMs: number;
}

export function loadConfig(): ControlPlaneConfig {
	const host = process.env.CP_HOST || '127.0.0.1';
	const port = Number.parseInt(process.env.CP_PORT || '18420', 10);
	const stateDir = process.env.CP_STATE_DIR || join(os.homedir(), '.control-plane', 'state');
	const stateDbPath = process.env.CP_STATE_DB_PATH || undefined;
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
	if (!process.env.CP_WRKQ_DB_PATH && process.env.WRKQ_DB_PATH) {
		warnLegacyEnv('WRKQ_DB_PATH', 'CP_WRKQ_DB_PATH');
	}

	// Ghostty terminal API configuration
	const ghosttyApiPort = Number.parseInt(process.env.GHOSTTY_API_PORT || '19999', 10);
	const ghosttyApiHost = process.env.GHOSTTY_API_HOST || '127.0.0.1';

	// Agent Spaces configuration - CP_SPACES_HOME preferred, ASP_HOME for compat
	const aspHome = process.env.CP_SPACES_HOME || process.env.ASP_HOME || join(os.homedir(), '.asp');
	if (!process.env.CP_SPACES_HOME && process.env.ASP_HOME) {
		warnLegacyEnv('ASP_HOME', 'CP_SPACES_HOME');
	}
	const agentSpaces = {
		aspHome,
	};

	// EventHub buffer configuration
	const eventHubMaxEventsPerSpace = Number.parseInt(
		process.env.CP_EVENT_HUB_MAX_EVENTS_PER_SPACE || '1000',
		10,
	);
	const eventHubMaxEventAgeMs = Number.parseInt(
		process.env.CP_EVENT_HUB_MAX_EVENT_AGE_MS || String(60 * 60 * 1000),
		10,
	);

	return {
		host,
		port,
		stateDir,
		stateDbPath,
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
		eventHubMaxEventsPerSpace,
		eventHubMaxEventAgeMs,
	};
}

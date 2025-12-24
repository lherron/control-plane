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
	};
}

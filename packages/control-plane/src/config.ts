import os from 'node:os';
import { join } from 'node:path';
import {
	DEFAULT_CRON_DUE_LIMIT,
	DEFAULT_CRON_ERROR_BACKOFF_BASE_MS,
	DEFAULT_CRON_ERROR_BACKOFF_MAX_MS,
	DEFAULT_CRON_JOB_TIMEOUT_MS,
	DEFAULT_CRON_MAX_SCHEDULE_ERRORS,
	DEFAULT_CRON_POLL_INTERVAL_MS,
	DEFAULT_CRON_REAPER_MIN_INTERVAL_MS,
	DEFAULT_CRON_SESSION_RETENTION_MS,
	DEFAULT_CRON_STUCK_RUN_MS,
	DEFAULT_HEARTBEAT_ACK_MAX_CHARS,
	DEFAULT_HEARTBEAT_BUSY_RETRY_DELAY_MS,
	DEFAULT_HEARTBEAT_EVERY,
	DEFAULT_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS,
} from './scheduler/runtime-config.js';
import { parseDurationMs } from './scheduler/time.js';

const warnedLegacyEnv = new Set<string>();

const warnLegacyEnv = (legacyKey: string, preferredKey: string) => {
	if (warnedLegacyEnv.has(legacyKey)) return;
	warnedLegacyEnv.add(legacyKey);
	console.warn(`[config] ${legacyKey} is deprecated; use ${preferredKey} instead.`);
};

const parseBooleanEnv = (value: string | undefined, defaultValue: boolean): boolean => {
	if (value === undefined) return defaultValue;
	const normalized = value.trim().toLowerCase();
	if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
		return true;
	}
	if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
		return false;
	}
	return defaultValue;
};

const parseNumberEnv = (value: string | undefined, defaultValue: number): number => {
	const parsed = value ? Number.parseInt(value, 10) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : defaultValue;
};

const parseCsv = (value: string | undefined): string[] => {
	if (!value) return [];
	return value
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
};

const parseDurationEnv = (
	value: string | undefined,
	defaultValueMs: number,
	options?: { defaultUnit?: 'ms' | 's' | 'm' | 'h' | 'd' | 'w' },
): number => {
	if (!value || !value.trim()) return defaultValueMs;
	try {
		return parseDurationMs(value, options);
	} catch {
		return defaultValueMs;
	}
};

const parseOptionalDurationEnv = (
	value: string | undefined,
	defaultValueMs: number,
	options?: { defaultUnit?: 'ms' | 's' | 'm' | 'h' | 'd' | 'w' },
): number | undefined => {
	if (!value || !value.trim()) return defaultValueMs;
	const normalized = value.trim().toLowerCase();
	if (
		normalized === 'false' ||
		normalized === 'off' ||
		normalized === '0' ||
		normalized === 'none'
	) {
		return undefined;
	}
	try {
		return parseDurationMs(value, options);
	} catch {
		return defaultValueMs;
	}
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
	cronEnabled: boolean;
	heartbeatEnabled: boolean;
	cronPollIntervalMs: number;
	cronDueLimit: number;
	cronJobTimeoutMs: number;
	cronStuckRunMs: number;
	cronMaxScheduleErrors: number;
	cronErrorBackoffBaseMs: number;
	cronErrorBackoffMaxMs: number;
	cronSessionRetentionMs?: number;
	cronReaperMinIntervalMs: number;
	heartbeatDefaultEvery: string;
	heartbeatAckMaxChars: number;
	heartbeatBusyRetryDelayMs: number;
	heartbeatWakeNowBusyMaxWaitMs: number;
	webhookHostAllowlist: string[];
	webhookAllowPrivateIp: boolean;
	cronWebhookToken?: string;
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
	const eventHubMaxEventsPerSpace = parseNumberEnv(
		process.env.CP_EVENT_HUB_MAX_EVENTS_PER_SPACE,
		1000,
	);
	const eventHubMaxEventAgeMs = parseNumberEnv(
		process.env.CP_EVENT_HUB_MAX_EVENT_AGE_MS,
		60 * 60 * 1000,
	);

	const cronEnabled = parseBooleanEnv(process.env.CP_CRON_ENABLED, true);
	const heartbeatEnabled = parseBooleanEnv(process.env.CP_HEARTBEAT_ENABLED, true);
	const cronPollIntervalMs = parseNumberEnv(
		process.env.CP_CRON_POLL_INTERVAL_MS,
		DEFAULT_CRON_POLL_INTERVAL_MS,
	);
	const cronDueLimit = parseNumberEnv(process.env.CP_CRON_DUE_LIMIT, DEFAULT_CRON_DUE_LIMIT);
	const cronJobTimeoutMs = parseNumberEnv(
		process.env.CP_CRON_JOB_TIMEOUT_MS,
		DEFAULT_CRON_JOB_TIMEOUT_MS,
	);
	const cronStuckRunMs = parseNumberEnv(
		process.env.CP_CRON_STUCK_RUN_MS,
		DEFAULT_CRON_STUCK_RUN_MS,
	);
	const cronMaxScheduleErrors = parseNumberEnv(
		process.env.CP_CRON_MAX_SCHEDULE_ERRORS,
		DEFAULT_CRON_MAX_SCHEDULE_ERRORS,
	);
	const cronErrorBackoffBaseMs = parseNumberEnv(
		process.env.CP_CRON_ERROR_BACKOFF_BASE_MS,
		DEFAULT_CRON_ERROR_BACKOFF_BASE_MS,
	);
	const cronErrorBackoffMaxMs = parseNumberEnv(
		process.env.CP_CRON_ERROR_BACKOFF_MAX_MS,
		DEFAULT_CRON_ERROR_BACKOFF_MAX_MS,
	);
	const cronSessionRetentionMs = parseOptionalDurationEnv(
		process.env.CP_CRON_SESSION_RETENTION,
		DEFAULT_CRON_SESSION_RETENTION_MS,
		{ defaultUnit: 'h' },
	);
	const cronReaperMinIntervalMs = parseDurationEnv(
		process.env.CP_CRON_REAPER_MIN_INTERVAL_MS,
		DEFAULT_CRON_REAPER_MIN_INTERVAL_MS,
		{ defaultUnit: 'm' },
	);
	const heartbeatDefaultEvery = process.env.CP_HEARTBEAT_DEFAULT_EVERY || DEFAULT_HEARTBEAT_EVERY;
	const heartbeatAckMaxChars = parseNumberEnv(
		process.env.CP_HEARTBEAT_ACK_MAX_CHARS,
		DEFAULT_HEARTBEAT_ACK_MAX_CHARS,
	);
	const heartbeatBusyRetryDelayMs = parseNumberEnv(
		process.env.CP_HEARTBEAT_BUSY_RETRY_DELAY_MS,
		DEFAULT_HEARTBEAT_BUSY_RETRY_DELAY_MS,
	);
	const heartbeatWakeNowBusyMaxWaitMs = parseNumberEnv(
		process.env.CP_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS,
		DEFAULT_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS,
	);
	const webhookHostAllowlist = parseCsv(process.env.CP_WEBHOOK_HOST_ALLOWLIST);
	const webhookAllowPrivateIp = parseBooleanEnv(process.env.CP_WEBHOOK_ALLOW_PRIVATE_IP, false);
	const cronWebhookToken = process.env.CP_CRON_WEBHOOK_TOKEN || undefined;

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
		cronEnabled,
		heartbeatEnabled,
		cronPollIntervalMs,
		cronDueLimit,
		cronJobTimeoutMs,
		cronStuckRunMs,
		cronMaxScheduleErrors,
		cronErrorBackoffBaseMs,
		cronErrorBackoffMaxMs,
		cronSessionRetentionMs,
		cronReaperMinIntervalMs,
		heartbeatDefaultEvery,
		heartbeatAckMaxChars,
		heartbeatBusyRetryDelayMs,
		heartbeatWakeNowBusyMaxWaitMs,
		webhookHostAllowlist,
		webhookAllowPrivateIp,
		cronWebhookToken,
	};
}

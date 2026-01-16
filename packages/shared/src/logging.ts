/**
 * Unified Logging Module for Rex
 *
 * Provides structured logging with:
 * - Consistent LogEvent schema across all components
 * - Multiple sinks (stdout, file with rotation)
 * - Automatic redaction of sensitive data
 * - Truncation of large payloads
 * - Correlation via trace fields
 */

import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// ============================================================================
// Types
// ============================================================================

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogComponent =
	| 'control-plane'
	| 'gateway-core'
	| 'gateway-discord'
	| 'hooks-bin'
	| 'hooks-runtime'
	| 'session-agent-sdk'
	| 'session-agent-spaces'
	| 'sidecar'
	| 'cli';

export interface LogTrace {
	projectId?: string;
	runId?: string;
	gatewayId?: string;
	uiId?: string;
	sessionId?: string;
	toolUseId?: string;
	hookEventName?: string;
	requestId?: string;
}

export interface LogError {
	name?: string;
	message: string;
	stack?: string;
}

export interface LogEvent {
	ts: number;
	level: LogLevel;
	component: LogComponent;
	event: string;
	message?: string;
	trace?: LogTrace;
	data?: Record<string, unknown>;
	err?: LogError;
}

export interface LogSink {
	write(event: LogEvent): void;
	flush?(): void;
}

export interface LoggerConfig {
	component: LogComponent;
	level?: LogLevel;
	sinks?: LogSink[];
	/** Base directory for file logs (default: ~/.rex/logs) */
	logDir?: string;
	/** Maximum chars for any string field in data (default: 2000) */
	maxChars?: number;
	/** Enable sensitive logging - logs full payloads (default: false) */
	sensitive?: boolean;
	/** Days to retain log files (default: 7) */
	retentionDays?: number;
}

// ============================================================================
// Log Level Utilities
// ============================================================================

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
	debug: 0,
	info: 1,
	warn: 2,
	error: 3,
};

function shouldLog(configLevel: LogLevel, eventLevel: LogLevel): boolean {
	return LOG_LEVEL_PRIORITY[eventLevel] >= LOG_LEVEL_PRIORITY[configLevel];
}

function parseLogLevel(level: string | undefined): LogLevel {
	if (level && level in LOG_LEVEL_PRIORITY) {
		return level as LogLevel;
	}
	return 'info';
}

// ============================================================================
// Redaction & Truncation
// ============================================================================

/** Patterns that indicate sensitive data */
const SENSITIVE_PATTERNS = [
	/sk-[a-zA-Z0-9]{20,}/g, // Anthropic API keys
	/xoxb-[a-zA-Z0-9-]+/g, // Slack bot tokens
	/xoxp-[a-zA-Z0-9-]+/g, // Slack user tokens
	/ghp_[a-zA-Z0-9]{36}/g, // GitHub personal access tokens
	/gho_[a-zA-Z0-9]{36}/g, // GitHub OAuth tokens
	/Bearer\s+[a-zA-Z0-9._-]+/gi, // Bearer tokens
	/Authorization:\s*[^\s]+/gi, // Authorization headers
	/password["']?\s*[:=]\s*["']?[^"'\s]+/gi, // Password assignments
	/api[_-]?key["']?\s*[:=]\s*["']?[^"'\s]+/gi, // API key assignments
	/secret["']?\s*[:=]\s*["']?[^"'\s]+/gi, // Secret assignments
	/token["']?\s*[:=]\s*["']?[^"'\s]+/gi, // Token assignments
];

/** Environment variables to always redact */
const REDACTED_ENV_VARS = [
	'CP_TOKEN',
	'DISCORD_TOKEN',
	'DISCORD_MASTER_TOKEN',
	'DISCORD_BLASTER_TOKEN',
	'ANTHROPIC_API_KEY',
	'OPENAI_API_KEY',
	'SLACK_TOKEN',
	'GITHUB_TOKEN',
	'AWS_SECRET_ACCESS_KEY',
];

/**
 * Redact sensitive patterns from a string
 */
export function redactString(value: string): string {
	let result = value;
	for (const pattern of SENSITIVE_PATTERNS) {
		result = result.replace(pattern, '[REDACTED]');
	}
	return result;
}

/**
 * Truncate a string to maxChars, adding ellipsis if truncated
 */
export function truncate(value: string, maxChars: number): string {
	if (value.length <= maxChars) return value;
	return `${value.slice(0, maxChars - 3)}...`;
}

/**
 * Deep redact and truncate an object
 */
export function redactDeep(
	value: unknown,
	options: { maxChars?: number; sensitive?: boolean } = {},
): unknown {
	const { maxChars = 2000, sensitive = false } = options;

	if (value === null || value === undefined) {
		return value;
	}

	if (typeof value === 'string') {
		let result = value;
		// Always redact sensitive patterns, even in sensitive mode
		result = redactString(result);
		// Truncate unless in sensitive mode
		if (!sensitive) {
			result = truncate(result, maxChars);
		}
		return result;
	}

	if (typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}

	if (Array.isArray(value)) {
		return value.map((item) => redactDeep(item, options));
	}

	if (typeof value === 'object') {
		const result: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value)) {
			// Check if this key should be fully redacted
			const lowerKey = key.toLowerCase();
			if (
				lowerKey.includes('password') ||
				lowerKey.includes('secret') ||
				lowerKey.includes('token') ||
				lowerKey.includes('apikey') ||
				lowerKey.includes('api_key') ||
				REDACTED_ENV_VARS.some((env) => lowerKey === env.toLowerCase())
			) {
				result[key] = '[REDACTED]';
			} else {
				result[key] = redactDeep(val, options);
			}
		}
		return result;
	}

	return String(value);
}

// ============================================================================
// Error Utilities
// ============================================================================

/**
 * Convert an unknown error to a LogError object
 */
export function asError(error: unknown): LogError {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack,
		};
	}
	if (typeof error === 'string') {
		return { message: error };
	}
	return { message: String(error) };
}

// ============================================================================
// Sinks
// ============================================================================

/**
 * No-op sink - discards all events
 * Used when logging should be disabled (e.g., hooks-bin without log directory)
 */
export class NoopSink implements LogSink {
	write(_event: LogEvent): void {
		// Discard
	}
}

/**
 * Stdout sink - writes JSON or pretty-printed logs
 */
export class StdoutSink implements LogSink {
	private pretty: boolean;

	constructor(options: { pretty?: boolean } = {}) {
		this.pretty = options.pretty ?? process.env.CP_LOG_PRETTY === '1';
	}

	write(event: LogEvent): void {
		if (this.pretty) {
			const timestamp = new Date(event.ts).toISOString();
			const levelColor = this.getLevelColor(event.level);
			const level = event.level.toUpperCase().padEnd(5);
			const component = `[${event.component}]`;
			const msg = event.message ?? event.event;

			let line = `${timestamp} ${levelColor}${level}\x1b[0m ${component} ${msg}`;

			if (event.trace) {
				const traceStr = Object.entries(event.trace)
					.filter(([, v]) => v !== undefined)
					.map(([k, v]) => `${k}=${v}`)
					.join(' ');
				if (traceStr) {
					line += ` \x1b[90m${traceStr}\x1b[0m`;
				}
			}

			if (event.err) {
				line += `\n  \x1b[31mError: ${event.err.message}\x1b[0m`;
				if (event.err.stack) {
					line += `\n  ${event.err.stack.split('\n').slice(1).join('\n  ')}`;
				}
			}

			console.log(line);
		} else {
			console.log(JSON.stringify(event));
		}
	}

	private getLevelColor(level: LogLevel): string {
		switch (level) {
			case 'debug':
				return '\x1b[90m'; // gray
			case 'info':
				return '\x1b[36m'; // cyan
			case 'warn':
				return '\x1b[33m'; // yellow
			case 'error':
				return '\x1b[31m'; // red
		}
	}
}

/**
 * File sink - writes JSONL with daily rotation and retention
 */
export class FileSink implements LogSink {
	private component: LogComponent;
	private logDir: string;
	private retentionDays: number;
	private subDir?: string;
	private currentDate: string;
	private currentPath: string;
	private pending: Promise<void> = Promise.resolve();
	private lastDir?: string;

	constructor(options: {
		component: LogComponent;
		logDir: string;
		retentionDays?: number;
		subDir?: string;
	}) {
		this.component = options.component;
		this.logDir = options.logDir.replace(/^~/, homedir());
		this.retentionDays = options.retentionDays ?? 7;
		this.subDir = options.subDir;
		this.currentDate = this.getDateString();
		this.currentPath = this.buildPath(this.currentDate);
	}

	write(event: LogEvent): void {
		const dateStr = this.getDateString();

		// Rotate if date changed
		if (dateStr !== this.currentDate) {
			this.currentDate = dateStr;
			this.currentPath = this.buildPath(dateStr);
			this.cleanup();
		}

		const line = `${JSON.stringify(event)}\n`;
		const path = this.currentPath;
		const dir = dirname(path);
		this.pending = this.pending
			.then(async () => {
				try {
					if (this.lastDir !== dir) {
						mkdirSync(dir, { recursive: true });
						this.lastDir = dir;
					}
					await appendFile(path, line);
				} catch {
					// Best effort - don't fail on logging errors
				}
			})
			.catch(() => {
				// Swallow errors to keep queue alive
			});
	}

	flush(): void {
		void this.pending;
	}

	private getDateString(): string {
		return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
	}

	private buildPath(dateStr: string): string {
		const parts = [this.logDir, this.component];
		if (this.subDir) {
			parts.push(this.subDir);
		}
		parts.push(`${dateStr}.jsonl`);
		return join(...parts);
	}

	private cleanup(): void {
		try {
			const componentDir = this.subDir
				? join(this.logDir, this.component, this.subDir)
				: join(this.logDir, this.component);

			if (!existsSync(componentDir)) return;

			const files = readdirSync(componentDir).filter((f) => f.endsWith('.jsonl'));
			const cutoff = Date.now() - this.retentionDays * 24 * 60 * 60 * 1000;

			for (const file of files) {
				const filePath = join(componentDir, file);
				try {
					const stat = statSync(filePath);
					if (stat.mtime.getTime() < cutoff) {
						unlinkSync(filePath);
					}
				} catch {
					// Ignore individual file errors
				}
			}
		} catch {
			// Best effort cleanup
		}
	}
}

// ============================================================================
// Logger
// ============================================================================

export interface Logger {
	debug(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void;
	info(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void;
	warn(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void;
	error(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void;
	log(event: LogEvent): void;
	child(trace: Partial<LogTrace>): Logger;
}

class LoggerImpl implements Logger {
	private component: LogComponent;
	private level: LogLevel;
	private sinks: LogSink[];
	private maxChars: number;
	private sensitive: boolean;
	private baseTrace: Partial<LogTrace>;

	constructor(config: LoggerConfig, baseTrace: Partial<LogTrace> = {}) {
		this.component = config.component;
		this.level = config.level ?? parseLogLevel(process.env.CP_LOG_LEVEL);
		this.sinks = config.sinks ?? [];
		this.maxChars = config.maxChars ?? Number.parseInt(process.env.CP_LOG_MAX_CHARS ?? '2000', 10);
		this.sensitive = config.sensitive ?? process.env.CP_LOG_SENSITIVE === '1';
		this.baseTrace = baseTrace;
	}

	debug(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void {
		this.emit('debug', event, options);
	}

	info(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void {
		this.emit('info', event, options);
	}

	warn(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void {
		this.emit('warn', event, options);
	}

	error(event: string, options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>): void {
		this.emit('error', event, options);
	}

	log(event: LogEvent): void {
		if (!shouldLog(this.level, event.level)) return;

		// Redact and truncate data
		const sanitizedEvent: LogEvent = {
			...event,
			trace: { ...this.baseTrace, ...event.trace },
			data: event.data
				? (redactDeep(event.data, { maxChars: this.maxChars, sensitive: this.sensitive }) as Record<
						string,
						unknown
					>)
				: undefined,
		};

		for (const sink of this.sinks) {
			sink.write(sanitizedEvent);
		}
	}

	child(trace: Partial<LogTrace>): Logger {
		const childLogger = Object.create(this) as LoggerImpl;
		childLogger.baseTrace = { ...this.baseTrace, ...trace };
		return childLogger;
	}

	private emit(
		level: LogLevel,
		event: string,
		options?: Partial<Omit<LogEvent, 'ts' | 'level' | 'component'>>,
	): void {
		this.log({
			ts: Date.now(),
			level,
			component: this.component,
			event,
			...options,
		});
	}
}

/**
 * Create a logger instance
 */
export function createLogger(config: LoggerConfig): Logger {
	const sinks: LogSink[] = config.sinks ?? [];

	// Add default stdout sink if no sinks provided
	if (sinks.length === 0) {
		sinks.push(new StdoutSink());
	}

	// Add file sink if logDir is configured
	const logDir = config.logDir ?? process.env.CP_LOG_DIR;
	if (logDir) {
		sinks.push(
			new FileSink({
				component: config.component,
				logDir,
				retentionDays:
					config.retentionDays ?? Number.parseInt(process.env.CP_LOG_RETENTION_DAYS ?? '7', 10),
			}),
		);
	}

	return new LoggerImpl({ ...config, sinks });
}

// ============================================================================
// Default Loggers (lazily initialized)
// ============================================================================

const loggers = new Map<LogComponent, Logger>();

/**
 * Get or create a logger for a component
 */
export function getLogger(component: LogComponent): Logger {
	let logger = loggers.get(component);
	if (!logger) {
		logger = createLogger({ component });
		loggers.set(component, logger);
	}
	return logger;
}

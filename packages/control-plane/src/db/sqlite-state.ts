import { Database } from 'bun:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { Logger } from '@lherron/shared';
import { ensureDir } from '../fs.js';
import { runMigrations } from './migrations/index.js';

type SqliteDatabase = InstanceType<typeof Database>;

const DEFAULT_DB_FILENAME = 'control-plane.db';
const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export interface SqliteStateOptions {
	stateDir: string;
	dbPath?: string;
	logger?: Logger;
}

export interface TransactionOptions {
	retries?: number;
	minDelayMs?: number;
	maxDelayMs?: number;
	backoffFactor?: number;
	beginImmediate?: boolean;
}

function resolveDbPath(stateDir: string, dbPath?: string): string {
	const rawPath = dbPath ?? join(stateDir, DEFAULT_DB_FILENAME);
	const absPath = resolve(rawPath);
	try {
		const dirPath = realpathSync(dirname(absPath));
		return join(dirPath, basename(absPath));
	} catch {
		return absPath;
	}
}

function sleepMs(ms: number): void {
	if (ms <= 0) return;
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isRetryableError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const code = (err as { code?: string }).code;
	return code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED';
}

function withRetries<T>(fn: () => T, options?: TransactionOptions): T {
	const retries = options?.retries ?? 5;
	let delayMs = options?.minDelayMs ?? 25;
	const maxDelayMs = options?.maxDelayMs ?? 500;
	const backoffFactor = options?.backoffFactor ?? 2;

	let attempt = 0;
	for (;;) {
		try {
			return fn();
		} catch (err) {
			if (!isRetryableError(err) || attempt >= retries) throw err;
			sleepMs(delayMs);
			delayMs = Math.min(Math.floor(delayMs * backoffFactor), maxDelayMs);
			attempt += 1;
		}
	}
}

export class SqliteState {
	readonly db: SqliteDatabase;
	readonly dbPath: string;

	private constructor(db: SqliteDatabase, dbPath: string) {
		this.db = db;
		this.dbPath = dbPath;
	}

	static open(options: SqliteStateOptions): SqliteState {
		const dbPath = resolveDbPath(options.stateDir, options.dbPath);
		ensureDir(dirname(dbPath));

		const db = new Database(dbPath);
		db.exec('PRAGMA journal_mode = WAL');
		db.exec('PRAGMA synchronous = NORMAL');
		db.exec('PRAGMA foreign_keys = ON');
		db.exec(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`);

		options.logger?.info('cp.db.open', {
			message: 'Opened SQLite control plane database',
			data: { dbPath },
		});

		runMigrations(db, options.logger);

		const appliedVersions = db
			.prepare('SELECT version FROM schema_migrations ORDER BY version')
			.all()
			.map((row) => (row as { version: number }).version);

		options.logger?.info('cp.db.migrations.complete', {
			message: 'SQLite migrations applied',
			data: { dbPath, versions: appliedVersions },
		});

		return new SqliteState(db, dbPath);
	}

	close(): void {
		this.db.close();
	}

	transaction<T>(fn: (db: SqliteDatabase) => T, options?: TransactionOptions): T {
		const run = () => {
			if (options?.beginImmediate) {
				this.db.exec('BEGIN IMMEDIATE');
				try {
					const result = fn(this.db);
					this.db.exec('COMMIT');
					return result;
				} catch (err) {
					this.db.exec('ROLLBACK');
					throw err;
				}
			}
			const txn = this.db.transaction(() => fn(this.db));
			return txn();
		};
		return withRetries(run, options);
	}
}

export function resolveStateDbPath(stateDir: string, dbPath?: string): string {
	return resolveDbPath(stateDir, dbPath);
}

export function sqliteDbExists(stateDir: string, dbPath?: string): boolean {
	return existsSync(resolveDbPath(stateDir, dbPath));
}

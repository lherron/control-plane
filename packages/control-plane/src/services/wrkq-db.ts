/**
 * WRKQ Database Utilities
 *
 * Provides SQLite database access for WRKQ task management.
 * Uses sql.js for in-memory SQLite with file persistence.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';
import type { ProjectRegistry } from '../registry.js';
import type { ProjectConfig } from '@lherron/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let sqlJs: SqlJsStatic | null = null;

export class WrkqDbUnavailableError extends Error {
	constructor(
		message: string,
		public cause?: Error
	) {
		super(message);
		this.name = 'WrkqDbUnavailableError';
	}
}

export class WrkqNotFoundError extends Error {
	status = 404;
}

export class WrkqConflictError extends Error {
	status = 409;
}

/**
 * Resolve the WRKQ database path for a project.
 */
export function resolveWrkqDbPath(project: ProjectConfig): string {
	if (!project.wrkqEnabled || !project.wrkqDbPath) {
		throw new WrkqDbUnavailableError(`Project ${project.projectId} does not have WRKQ enabled`);
	}
	return project.wrkqDbPath;
}

/**
 * Initialize sql.js with the WASM binary.
 */
async function getSqlJs(): Promise<SqlJsStatic> {
	if (sqlJs) return sqlJs;

	// In npm workspaces monorepo, sql.js is hoisted to root node_modules
	// From dist/services/wrkq-db.js, go up to monorepo root (4 levels)
	const monorepoRoot = path.resolve(__dirname, '../../../../');
	const wasmDir = path.join(monorepoRoot, 'node_modules/sql.js/dist');

	sqlJs = await initSqlJs({
		locateFile: (file: string) => path.join(wasmDir, file),
	});

	return sqlJs;
}

/**
 * Open a SQLite database from a file path.
 */
async function openDatabase(resolvedPath: string): Promise<SqlJsDatabase> {
	try {
		const bytes = await fsp.readFile(resolvedPath);
		const SQL = await getSqlJs();
		return new SQL.Database(new Uint8Array(bytes));
	} catch (err) {
		throw new WrkqDbUnavailableError(
			`SQLite database not found or unreadable at ${resolvedPath}. Run "wrkq init" first.`,
			err as Error
		);
	}
}

/**
 * Execute a read-only operation on a WRKQ database.
 */
export async function withWrkqDb<T>(
	registry: ProjectRegistry,
	projectId: string,
	fn: (db: SqlJsDatabase) => T | Promise<T>
): Promise<T> {
	const project = registry.getProject(projectId);
	if (!project) {
		throw new WrkqNotFoundError(`Project not found: ${projectId}`);
	}

	const resolvedPath = resolveWrkqDbPath(project);
	const db = await openDatabase(resolvedPath);
	try {
		return await fn(db);
	} finally {
		db.close();
	}
}

/**
 * Execute a write operation on a WRKQ database.
 * Persists changes back to the file after the operation.
 */
export async function withWrkqDbWrite<T>(
	registry: ProjectRegistry,
	projectId: string,
	fn: (db: SqlJsDatabase) => T | Promise<T>
): Promise<T> {
	const project = registry.getProject(projectId);
	if (!project) {
		throw new WrkqNotFoundError(`Project not found: ${projectId}`);
	}

	const resolvedPath = resolveWrkqDbPath(project);
	const db = await openDatabase(resolvedPath);
	try {
		const result = await fn(db);
		const data = db.export();
		await fsp.writeFile(resolvedPath, data);
		return result;
	} finally {
		db.close();
	}
}

/**
 * Execute a SQL query and return all rows as an array of objects.
 */
export function runAll<T extends Record<string, unknown>>(
	db: SqlJsDatabase,
	sql: string,
	params: Array<string | number | null> = []
): T[] {
	const stmt = db.prepare(sql);
	stmt.bind(params);
	const rows: T[] = [];
	while (stmt.step()) {
		rows.push(stmt.getAsObject() as T);
	}
	stmt.free();
	return rows;
}

/**
 * Parse a JSON string into a labels array, returning empty array on failure.
 */
export function parseLabels(raw: unknown): string[] {
	if (typeof raw !== 'string' || raw.trim() === '') return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

/**
 * Parse a JSON string into a metadata object, returning null on failure.
 */
export function parseMeta(raw: unknown): Record<string, unknown> | null {
	if (typeof raw !== 'string' || raw.trim() === '') return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * Generate the next sequential ID for a table with a given prefix.
 */
export function generateNextId(db: SqlJsDatabase, prefix: string, table: string): string {
	const rows = runAll<{ id: string }>(
		db,
		`SELECT id FROM ${table} WHERE id LIKE '${prefix}-%' ORDER BY length(id) DESC, id DESC LIMIT 1`
	);
	let nextNum = 1;
	if (rows.length > 0) {
		const lastId = rows[0].id;
		const numPart = lastId.split('-')[1];
		if (numPart) {
			nextNum = parseInt(numPart, 10) + 1;
		}
	}
	return `${prefix}-${nextNum.toString().padStart(5, '0')}`;
}

/**
 * Get or create an actor UUID by slug.
 */
export async function getActorUuid(db: SqlJsDatabase, slug: string): Promise<string> {
	const rows = runAll<{ uuid: string }>(db, 'SELECT uuid FROM actors WHERE slug = ?', [slug]);
	if (rows.length > 0) {
		return rows[0].uuid;
	}
	// Create actor if not found
	const uuid = crypto.randomUUID();
	db.run('INSERT INTO actors (uuid, slug, role) VALUES (?, ?, ?)', [uuid, slug, 'agent']);
	return uuid;
}

/**
 * Get the database health status for a WRKQ project.
 */
export async function getWrkqDbHealth(
	registry: ProjectRegistry,
	projectId: string
): Promise<{ ok: boolean; path: string; schemaVersion: string | null; error?: string }> {
	const project = registry.getProject(projectId);
	if (!project) {
		return { ok: false, path: '', schemaVersion: null, error: `Project not found: ${projectId}` };
	}

	if (!project.wrkqEnabled || !project.wrkqDbPath) {
		return { ok: false, path: '', schemaVersion: null, error: `Project ${projectId} does not have WRKQ enabled` };
	}

	const resolvedPath = project.wrkqDbPath;
	try {
		let schemaVersion: string | null = null;
		await withWrkqDb(registry, projectId, (db) => {
			const stmt = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1');
			if (stmt.step()) {
				const row = stmt.getAsObject() as { version?: string };
				schemaVersion = row.version ?? null;
			}
			stmt.free();
		});
		return { ok: true, path: resolvedPath, schemaVersion };
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unknown database error';
		return { ok: false, path: resolvedPath, schemaVersion: null, error: message };
	}
}

/**
 * List all WRKQ-enabled projects.
 */
export function getWrkqEnabledProjects(registry: ProjectRegistry): ProjectConfig[] {
	return registry.listProjects().filter((p) => p.wrkqEnabled && p.wrkqDbPath);
}

import type { ProjectConfig } from '@lherron/shared';
import type { IProjectRepository } from '../repository-interfaces.js';

let warnedLegacyDbPath = false;

export class WrkqDbUnavailableError extends Error {
	constructor(
		message: string,
		public cause?: Error,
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

export class WrkqNotSupportedError extends Error {
	status = 501;
}

export function getCanonicalWrkqDbPath(): string | null {
	if (!warnedLegacyDbPath && process.env.WRKQ_DB_PATH && !process.env.CP_WRKQ_DB_PATH) {
		warnedLegacyDbPath = true;
		console.warn('[wrkq] WRKQ_DB_PATH is deprecated; use CP_WRKQ_DB_PATH instead.');
	}
	return process.env.CP_WRKQ_DB_PATH || process.env.WRKQ_DB_PATH || null;
}

export function resolveWrkqDbPath(project: ProjectConfig): string {
	const canonical = getCanonicalWrkqDbPath();
	if (canonical) return canonical;
	if (project.wrkqEnabled === false) {
		throw new WrkqDbUnavailableError(`Project ${project.projectId} does not have WRKQ enabled`);
	}
	throw new WrkqDbUnavailableError('WRKQ database is not configured (set CP_WRKQ_DB_PATH)');
}

export function getWrkqProject(registry: IProjectRepository, projectId: string): ProjectConfig {
	const project = registry.getProject(projectId);
	if (!project) {
		throw new WrkqNotFoundError(`Project not found: ${projectId}`);
	}
	return project;
}

export function getWrkqEnabledProjects(registry: IProjectRepository): ProjectConfig[] {
	const canonical = getCanonicalWrkqDbPath();
	if (!canonical) {
		return [];
	}
	return registry.listProjects().filter((p) => p.wrkqEnabled !== false);
}

export function parseLabels(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw.filter((v) => typeof v === 'string');
	}
	if (typeof raw !== 'string' || raw.trim() === '') return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

export function parseMeta(raw: unknown): Record<string, unknown> | null {
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw !== 'string' || raw.trim() === '') return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

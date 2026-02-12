import type { ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { Catalogs, IProjectRepository } from './repository-interfaces.js';

export interface IntegrityIssue {
	code: string;
	message: string;
}

export interface CatalogIntegrityResult {
	projectId: ProjectId;
	issues: IntegrityIssue[];
}

const log = createLogger({ component: 'control-plane' });

export class CatalogIntegrityChecker {
	constructor(
		private readonly registry: IProjectRepository,
		private readonly _catalogs: Catalogs,
	) {}

	async checkProject(projectId: ProjectId): Promise<CatalogIntegrityResult> {
		const project = this.registry.getProject(projectId);
		if (!project) throw new Error('project not found');
		return { projectId, issues: [] };
	}

	async checkAll(): Promise<CatalogIntegrityResult[]> {
		const results: CatalogIntegrityResult[] = [];
		for (const project of this.registry.listProjects()) {
			results.push(await this.checkProject(project.projectId));
		}
		return results;
	}

	async logWarnings(): Promise<void> {
		const results = await this.checkAll();
		for (const result of results) {
			for (const issue of result.issues) {
				log.warn(`[${result.projectId}] ${issue.message}`);
			}
		}
	}
}

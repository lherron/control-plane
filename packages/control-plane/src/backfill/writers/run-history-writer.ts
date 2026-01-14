import type { RunDetail } from '@lherron/shared';
import type { IRunHistoryRepository } from '../../repository-interfaces.js';

export function writeRunDetail(repo: IRunHistoryRepository, detail: RunDetail): void {
	repo.saveRunDetail(detail);
}

import type { RunDetail } from '@lherron/shared';
import type { RunHistoryRepository } from '../../run-history-repository.js';

export function writeRunDetail(repo: RunHistoryRepository, detail: RunDetail): void {
	repo.saveRunDetail(detail);
}

import type { RunHistoryRepository } from '../../run-history-repository.js';
import type { RunDetail } from '@lherron/shared';

export function writeRunDetail(repo: RunHistoryRepository, detail: RunDetail): void {
	repo.saveRunDetail(detail);
}

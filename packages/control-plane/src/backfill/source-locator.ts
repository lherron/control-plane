import { join } from 'node:path';
import type { BackfillBackend, BackfillSource } from './types.js';

export function resolveDefaultSourcePath(opts: {
	stateDir: string;
	projectId: string;
	backend: BackfillBackend;
}): string | undefined {
	switch (opts.backend) {
		case 'pi':
			return join(opts.stateDir, 'pi', `${opts.projectId}.jsonl`);
		case 'agent-sdk':
			return undefined;
		default:
			return undefined;
	}
}

export function buildBackfillSource(opts: {
	backend: BackfillBackend;
	projectId: string;
	stateDir: string;
	path?: string;
	sessionId?: string;
}): BackfillSource {
	const resolved =
		opts.path ??
		resolveDefaultSourcePath({
			backend: opts.backend,
			projectId: opts.projectId,
			stateDir: opts.stateDir,
		});
	if (!resolved) {
		throw new Error(
			`No default source path for backend ${opts.backend}. Provide --source explicitly.`,
		);
	}
	return {
		backend: opts.backend,
		path: resolved,
		projectId: opts.projectId,
		sessionId: opts.sessionId,
	};
}

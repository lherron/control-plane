import { randomUUID } from 'node:crypto';
import type { PromptPatch, SessionId } from '@lherron/shared';

export interface StoredPromptPatch extends PromptPatch {
	patchId: string;
	createdAt: number;
	expiresAt?: number;
}

export class RuntimePatchStore {
	private readonly patches = new Map<SessionId, StoredPromptPatch[]>();

	addPatch(sessionId: SessionId, patch: PromptPatch): StoredPromptPatch {
		const stored: StoredPromptPatch = {
			...patch,
			patchId: randomUUID(),
			createdAt: Date.now(),
			expiresAt: patch.ttl ? Date.now() + patch.ttl : undefined,
		};
		const existing = this.patches.get(sessionId) ?? [];
		existing.push(stored);
		this.patches.set(sessionId, existing);
		this.cleanup(sessionId);
		return stored;
	}

	listPatches(sessionId: SessionId): StoredPromptPatch[] {
		this.cleanup(sessionId);
		return this.patches.get(sessionId) ?? [];
	}

	deletePatch(sessionId: SessionId, patchId: string): boolean {
		const existing = this.patches.get(sessionId);
		if (!existing) return false;
		const next = existing.filter((patch) => patch.patchId !== patchId);
		this.patches.set(sessionId, next);
		return next.length !== existing.length;
	}

	getSessionPatches(sessionId: SessionId): StoredPromptPatch[] {
		return this.listPatches(sessionId).filter((patch) => patch.scope === 'session');
	}

	consumeRunPatches(sessionId: SessionId): StoredPromptPatch[] {
		this.cleanup(sessionId);
		const existing = this.patches.get(sessionId) ?? [];
		const runPatches = existing.filter((patch) => patch.scope === 'run');
		const remaining = existing.filter((patch) => patch.scope !== 'run');
		this.patches.set(sessionId, remaining);
		return runPatches;
	}

	private cleanup(sessionId: SessionId): void {
		const existing = this.patches.get(sessionId);
		if (!existing) return;
		const now = Date.now();
		const filtered = existing.filter((patch) => !patch.expiresAt || patch.expiresAt > now);
		this.patches.set(sessionId, filtered);
	}
}

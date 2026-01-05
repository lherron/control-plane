import { createHash, randomUUID } from 'node:crypto';
import type {
	CodeInjection,
	HookInjection,
	InjectionResult,
	SessionId,
	SkillInjection,
	ToolInjection,
} from '@lherron/shared';
import ts from 'typescript';

export type InjectionCreateInput =
	| {
			kind: 'skill';
			name: string;
			description: string;
			markdown: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  }
	| {
			kind: 'hook';
			name: string;
			events: string[];
			typescript: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  }
	| {
			kind: 'tool';
			name: string;
			description: string;
			schema: Record<string, unknown>;
			typescript: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  };

function hashContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

function validateTypeScript(source: string): void {
	const result = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
		reportDiagnostics: true,
	});
	const diagnostics = result.diagnostics ?? [];
	const errors = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
	if (errors.length === 0) return;
	const [first] = errors;
	const message = ts.flattenDiagnosticMessageText(first.messageText, '\n');
	if (first.file && typeof first.start === 'number') {
		const { line, character } = first.file.getLineAndCharacterOfPosition(first.start);
		throw new Error(`TypeScript error at ${line + 1}:${character + 1} - ${message}`);
	}
	throw new Error(`TypeScript error: ${message}`);
}

export class InjectionRegistry {
	private readonly injections = new Map<SessionId, CodeInjection[]>();

	list(sessionId: SessionId): CodeInjection[] {
		this.cleanup(sessionId);
		return this.injections.get(sessionId) ?? [];
	}

	get(sessionId: SessionId, injectionId: string): CodeInjection | undefined {
		this.cleanup(sessionId);
		return this.list(sessionId).find((entry) => entry.injectionId === injectionId);
	}

	remove(sessionId: SessionId, injectionId: string): boolean {
		const existing = this.injections.get(sessionId) ?? [];
		const next = existing.filter((entry) => entry.injectionId !== injectionId);
		this.injections.set(sessionId, next);
		return next.length !== existing.length;
	}

	create(sessionId: SessionId, input: InjectionCreateInput): InjectionResult {
		const injectedAt = Date.now();
		const expiresAt = input.ttl ? injectedAt + input.ttl : undefined;
		const injectionId = randomUUID();

		let injection: CodeInjection;
		if (input.kind === 'skill') {
			const contentHash = hashContent(input.markdown);
			injection = {
				kind: 'skill',
				injectionId,
				name: input.name,
				description: input.description,
				markdown: input.markdown,
				contentHash,
				scope: input.scope,
				ttl: input.ttl,
				expiresAt,
				reason: input.reason,
				actor: input.actor,
				injectedAt,
			} satisfies SkillInjection;
		} else if (input.kind === 'hook') {
			validateTypeScript(input.typescript);
			const contentHash = hashContent(input.typescript);
			injection = {
				kind: 'hook',
				injectionId,
				name: input.name,
				events: input.events,
				typescript: input.typescript,
				contentHash,
				scope: input.scope,
				ttl: input.ttl,
				expiresAt,
				reason: input.reason,
				actor: input.actor,
				injectedAt,
			} satisfies HookInjection;
		} else {
			validateTypeScript(input.typescript);
			const contentHash = hashContent(input.typescript);
			injection = {
				kind: 'tool',
				injectionId,
				name: input.name,
				description: input.description,
				schema: input.schema,
				typescript: input.typescript,
				contentHash,
				scope: input.scope,
				ttl: input.ttl,
				expiresAt,
				reason: input.reason,
				actor: input.actor,
				injectedAt,
			} satisfies ToolInjection;
		}

		const existing = this.injections.get(sessionId) ?? [];
		existing.push(injection);
		this.injections.set(sessionId, existing);
		this.cleanup(sessionId);

		return {
			success: true,
			injectionId,
			contentHash: injection.contentHash,
			compiled: injection.kind !== 'skill',
			expiresAt: injection.expiresAt,
		};
	}

	consumeRunInjections(sessionId: SessionId): CodeInjection[] {
		this.cleanup(sessionId);
		const existing = this.injections.get(sessionId) ?? [];
		const runInjections = existing.filter((entry) => entry.scope === 'run');
		const remaining = existing.filter((entry) => entry.scope !== 'run');
		this.injections.set(sessionId, remaining);
		return runInjections;
	}

	getSessionInjections(sessionId: SessionId): CodeInjection[] {
		this.cleanup(sessionId);
		return (this.injections.get(sessionId) ?? []).filter((entry) => entry.scope === 'session');
	}

	private cleanup(sessionId: SessionId): void {
		const existing = this.injections.get(sessionId);
		if (!existing) return;
		const now = Date.now();
		const filtered = existing.filter((entry) => !entry.expiresAt || entry.expiresAt > now);
		this.injections.set(sessionId, filtered);
	}
}

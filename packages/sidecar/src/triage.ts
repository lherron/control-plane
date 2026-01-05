import type { NormalizedInput, ProjectId, SidecarConfig, TriageResult } from '@lherron/shared';

export interface SidecarTriageContext {
	projectId: ProjectId;
	sidecar?: SidecarConfig;
	recentTranscript?: string;
	sessionMeta?: Record<string, unknown>;
}

export interface SidecarTriageService {
	triage(input: NormalizedInput, context: SidecarTriageContext): Promise<TriageResult>;
}

const COMMAND_PATTERNS = [
	/^\/status\b/i,
	/^\/help\b/i,
	/^\/restart\b/i,
	/^\/clear(?:-session)?\b/i,
];

const SIMPLE_QUESTION_PATTERNS = [
	/^what('s| is) (the )?(time|date)/i,
	/^(hi|hello|hey)[\s!.]*$/i,
	/^how are you/i,
	/^what are you (doing|working on)/i,
];

const COMPLEX_TASK_PATTERNS = [
	/\b(fix|bug|error|exception|stack trace|traceback)\b/i,
	/\b(build|test|deploy|release|merge|commit|pr)\b/i,
	/\b(refactor|implement|debug|investigate|optimi[sz]e)\b/i,
	/\b(file|repo|repository|code|function|class|module|package)\b/i,
	/\b(npm|pnpm|yarn|tsc|typescript|javascript|node|deno|python|go|rust|java)\b/i,
	/\b[\w.-]+\.(ts|tsx|js|jsx|json|md|py|go|rs|java|rb|cs|cpp|c|h|yaml|yml)\b/i,
	/```/,
];

const compilePatterns = (patterns?: string[]): RegExp[] => {
	if (!patterns?.length) return [];
	const compiled: RegExp[] = [];
	for (const pattern of patterns) {
		try {
			compiled.push(new RegExp(pattern, 'i'));
		} catch {
			// Ignore invalid regex patterns to avoid breaking triage.
		}
	}
	return compiled;
};

export class HybridTriageService implements SidecarTriageService {
	async triage(input: NormalizedInput, context: SidecarTriageContext): Promise<TriageResult> {
		const sidecar = context.sidecar;
		if (!sidecar?.enabled) {
			return { handler: 'agent', reason: 'sidecar_disabled' };
		}

		const content = input.content.trim();
		const alwaysHandle = compilePatterns(sidecar.alwaysHandlePatterns);
		for (const pattern of alwaysHandle) {
			if (pattern.test(content)) {
				return { handler: 'sidecar', reason: 'always_handle_pattern' };
			}
		}

		const neverHandle = compilePatterns(sidecar.neverHandlePatterns);
		for (const pattern of neverHandle) {
			if (pattern.test(content)) {
				return { handler: 'agent', reason: 'never_handle_pattern' };
			}
		}

		if (COMMAND_PATTERNS.some((pattern) => pattern.test(content))) {
			return { handler: 'sidecar', reason: 'command_match' };
		}

		if (SIMPLE_QUESTION_PATTERNS.some((pattern) => pattern.test(content))) {
			return { handler: 'sidecar', reason: 'simple_question' };
		}

		if (COMPLEX_TASK_PATTERNS.some((pattern) => pattern.test(content))) {
			return { handler: 'agent', reason: 'complex_task' };
		}

		if (sidecar.mode === 'rules') {
			return { handler: 'agent', reason: 'rules_default_agent' };
		}

		return { handler: 'sidecar', reason: 'default_sidecar' };
	}
}

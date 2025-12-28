export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface PromptContext {
	sessionId: string;
	runId: string;
	projectId: string;
	cwd: string;

	basePrompt: string;
	contextFiles: Array<{
		path: string;
		content: string;
		source: 'global' | 'ancestor' | 'project';
	}>;
	skills: Array<{
		name: string;
		description: string;
		path: string;
		source: string;
	}>;
	tools: Array<{
		name: string;
		description: string;
		schema: Record<string, unknown>;
		source: 'builtin' | 'custom' | 'mcp';
		path?: string;
		mcpServer?: string;
	}>;
	hooks: Array<{
		path: string;
		events: string[];
	}>;

	projectCode: {
		skills: Array<{
			codeId: string;
			name: string;
			description: string;
			contentHash: string;
			filePath: string;
			enabled: boolean;
		}>;
		hooks: Array<{
			codeId: string;
			name: string;
			events: string[];
			contentHash: string;
			enabled: boolean;
		}>;
		tools: Array<{
			codeId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			enabled: boolean;
		}>;
	};

	injections: {
		skills: Array<{
			injectionId: string;
			name: string;
			description: string;
			contentHash: string;
			filePath: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		hooks: Array<{
			injectionId: string;
			name: string;
			events: string[];
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		tools: Array<{
			injectionId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
	};

	staticOverrides: {
		systemPrompt?: string;
		appendPrompt?: string;
		mode: 'replace' | 'append';
	};

	userPrompt?: string;

	settings: RuntimeSettings;
	model: {
		provider: string;
		id: string;
		thinkingLevel: ThinkingLevel;
		contextWindow: number;
	};

	composedPrompt: string;
	requestMessages: Array<{
		role: 'system' | 'user';
		content: string;
	}>;

	timestamp: number;
	tokenEstimate: number;
}

export interface RuntimeSettings {
	queueMode: 'all' | 'one-at-a-time';
	compaction: {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
	};
	retry: {
		enabled: boolean;
		maxRetries: number;
		baseDelayMs: number;
	};
	hookTimeout: number;
	skills: {
		enabled: boolean;
		include?: string[];
		exclude?: string[];
		customDirs?: string[];
	};
}

export interface PromptPatch {
	type: 'append' | 'prepend' | 'replace' | 'section-replace' | 'regex';
	target?: 'basePrompt' | 'contextFiles' | 'skills' | 'composedPrompt' | 'userPrompt';
	content?: string;
	pattern?: string;
	replacement?: string;
	section?: string;
	scope: 'run' | 'session';
	ttl?: number;
	reason: string;
	actor: string;
}

export interface PromptPatchResult {
	success: boolean;
	target: NonNullable<PromptPatch['target']>;
	promptBefore: string;
	promptAfter: string;
	tokenDelta: number;
	patchId: string;
}

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
	type BlasterStatus,
	type MasterConfig,
	type MasterDecision,
	type NormalizedInput,
	type ProjectId,
	type RunId,
	createLogger,
} from '@lherron/shared';
import {
	type AgentSession,
	AuthStorage,
	SessionManager,
	createAgentSession,
	discoverModels,
} from '@mariozechner/pi-coding-agent';
import { MASTER_SYSTEM_PROMPT } from './system-prompt.js';
import { createBlasterStatusTool } from './tools/blaster-status.js';
import { type CancelResult, createCancelRunTool } from './tools/control.js';
import { createDecisionTool } from './tools/decision.js';
import {
	type PreferenceValue,
	type StoredPreference,
	createGetPreferenceTool,
	createListPreferencesTool,
	createSetPreferenceTool,
} from './tools/preferences.js';
import { type ProjectInfo, createProjectInfoTool } from './tools/project-info.js';
import { createTimeTool } from './tools/time.js';

const log = createLogger({ component: 'sidecar' });

function hasCredentials(path: string): boolean {
	if (!existsSync(path)) return false;
	try {
		const raw = readFileSync(path, 'utf8').trim();
		if (!raw) return false;
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		return Object.keys(parsed).length > 0;
	} catch {
		return false;
	}
}

function resolveAuthStoragePath(globalAgentDir: string): string {
	const authPath = join(globalAgentDir, 'auth.json');
	const oauthPath = join(globalAgentDir, 'oauth.json');
	if (hasCredentials(authPath)) return authPath;
	if (hasCredentials(oauthPath)) return oauthPath;
	if (existsSync(authPath)) return authPath;
	if (existsSync(oauthPath)) return oauthPath;
	return authPath;
}

const DEFAULT_MODEL = 'claude-3-haiku-20240307';
const DEFAULT_PROVIDER = 'anthropic';
const DEFAULT_DECISION_TIMEOUT_MS = 5000;
const SLOW_MODEL_DECISION_TIMEOUT_MS = 15000;

export interface MasterSessionConfig {
	projectId: ProjectId;
	cwd: string;
	stateDir?: string;
	master?: MasterConfig;

	// Tool callbacks
	/** Callback to get Blaster's current status */
	getBlasterStatus?: () => Promise<BlasterStatus>;
	/** Callback to get project info */
	getProjectInfo?: () => Promise<ProjectInfo>;
	/** Callback to cancel a run */
	cancelRun?: (runId?: RunId) => Promise<CancelResult>;
	/** Callback to get a user preference */
	getPreference?: (key: string) => Promise<StoredPreference | null>;
	/** Callback to set a user preference */
	setPreference?: (key: string, value: PreferenceValue) => Promise<void>;
	/** Callback to list all user preferences */
	listPreferences?: () => Promise<StoredPreference[]>;
}

export type MasterSessionState = 'idle' | 'starting' | 'ready' | 'prompting' | 'stopped' | 'error';

/**
 * MasterSession wraps a pi-session configured for Master's lightweight role.
 *
 * Key differences from full PiSession:
 * - Uses haiku model by default (fast, cheap)
 * - Uses a constrained tool set and requires make_decision
 * - Simple system prompt focused on triage
 * - In-memory session (no persistence needed)
 */
export class MasterSession {
	private state: MasterSessionState = 'idle';
	private session: AgentSession | null = null;
	private pendingRequest: {
		input: NormalizedInput;
		resolve: (decision: MasterDecision) => void;
		reject: (error: Error) => void;
		retried: boolean;
		decision?: MasterDecision;
	} | null = null;
	private decisionTimeoutMs = DEFAULT_DECISION_TIMEOUT_MS;

	constructor(private readonly config: MasterSessionConfig) {}

	/**
	 * Ensure the session is started. Safe to call multiple times.
	 */
	async ensureStarted(): Promise<void> {
		if (this.state === 'ready') return;
		if (this.state === 'starting') {
			// Wait for existing start to complete
			while (this.state === 'starting') {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			return;
		}

		this.state = 'starting';

		try {
			const modelId = this.config.master?.model ?? DEFAULT_MODEL;
			const provider = this.config.master?.provider ?? DEFAULT_PROVIDER;
			this.decisionTimeoutMs =
				modelId === DEFAULT_MODEL ? DEFAULT_DECISION_TIMEOUT_MS : SLOW_MODEL_DECISION_TIMEOUT_MS;

			// Set up auth storage and model registry (like shim-lite does)
			const globalAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
			const authStorage = new AuthStorage(resolveAuthStoragePath(globalAgentDir));
			const modelRegistry = discoverModels(authStorage, globalAgentDir);

			const model = modelRegistry.find(provider, modelId) ?? undefined;
			if (!model) {
				log.warn('master.model_lookup_warning', {
					message: `Model not found: ${provider}:${modelId}`,
					trace: { projectId: this.config.projectId },
				});
			}

			const decisionTool = createDecisionTool((decision) => {
				this.recordDecision(decision);
			});

			// Build custom tools array - start with core tools
			const customTools: Array<{ tool: never }> = [
				{ tool: decisionTool as never },
				{ tool: createTimeTool() as never },
			];

			// Add context tools if callbacks are provided
			if (this.config.getBlasterStatus) {
				customTools.push({ tool: createBlasterStatusTool(this.config.getBlasterStatus) as never });
			}
			if (this.config.getProjectInfo) {
				customTools.push({ tool: createProjectInfoTool(this.config.getProjectInfo) as never });
			}

			// Add control tools if callbacks are provided
			if (this.config.cancelRun) {
				customTools.push({ tool: createCancelRunTool(this.config.cancelRun) as never });
			}

			// Add preference tools if callbacks are provided
			if (this.config.getPreference) {
				customTools.push({ tool: createGetPreferenceTool(this.config.getPreference) as never });
			}
			if (this.config.setPreference) {
				customTools.push({ tool: createSetPreferenceTool(this.config.setPreference) as never });
			}
			if (this.config.listPreferences) {
				customTools.push({ tool: createListPreferencesTool(this.config.listPreferences) as never });
			}

			// Note: Context compaction is handled automatically by pi-session
			// via SettingsManager defaults (enabled=true, reserveTokens=16384, keepRecentTokens=20000)
			const { session } = await createAgentSession({
				cwd: this.config.cwd,
				model,
				thinkingLevel: 'off', // Haiku doesn't need thinking
				authStorage,
				modelRegistry,
				systemPrompt: MASTER_SYSTEM_PROMPT,
				// No built-in tools - Master uses custom tools only
				tools: [],
				// Custom tools: make_decision + optionally status/context tools
				customTools,
				// No hooks
				hooks: [],
				// No skills
				skills: [],
				// No context files
				contextFiles: [],
				// In-memory session (no persistence)
				sessionManager: SessionManager.inMemory(),
			});

			this.session = session;
			this.state = 'ready';

			log.info('master.session_started', {
				message: 'Master session started',
				trace: { projectId: this.config.projectId },
				data: { model: modelId, provider },
			});
		} catch (error) {
			this.state = 'error';
			log.error('master.session_start_failed', {
				message: 'Failed to start Master session',
				trace: { projectId: this.config.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			throw error;
		}
	}

	/**
	 * Ask Master to decide how to handle the input.
	 */
	async decide(input: NormalizedInput): Promise<MasterDecision> {
		await this.ensureStarted();

		if (!this.session || this.state !== 'ready') {
			throw new Error(`Cannot send message in state: ${this.state}`);
		}

		if (this.pendingRequest) {
			throw new Error('Master session already handling a request.');
		}

		this.state = 'prompting';
		log.info('master.decide_start', {
			message: 'Master decision requested',
			trace: { projectId: this.config.projectId },
			data: { contentLength: input.content.length, contentPreview: input.content.slice(0, 50) },
		});

		return new Promise((resolve, reject) => {
			const pending = {
				input,
				resolve,
				reject,
				retried: false,
				decision: undefined as MasterDecision | undefined,
			};
			this.pendingRequest = pending;
			this.runPromptAttempt(pending).catch((error) => {
				if (this.pendingRequest === pending) {
					this.pendingRequest = null;
					this.state = 'ready';
				}
				const err = error instanceof Error ? error : new Error(String(error));
				reject(err);
			});
		});
	}

	private recordDecision(decision: MasterDecision): void {
		if (!this.pendingRequest) {
			log.warn('master.decision_orphaned', {
				message: 'Received make_decision with no pending request',
				trace: { projectId: this.config.projectId },
			});
			return;
		}
		this.pendingRequest.decision = decision;
	}

	private async runPromptAttempt(
		pending: NonNullable<MasterSession['pendingRequest']>,
	): Promise<void> {
		const attempt = pending.retried ? 2 : 1;
		const startedAt = Date.now();
		const result = await this.promptOnce(pending.input.content, attempt);
		const elapsedMs = Date.now() - startedAt;

		const decision = pending.decision;
		if (decision) {
			log.info('master.decision_ready', {
				message: 'Master decision captured',
				trace: { projectId: this.config.projectId },
				data: { attempt, elapsedMs, action: decision.action },
			});
			this.finalizeDecision(pending, decision);
			return;
		}

		if (!pending.retried) {
			pending.retried = true;
			log.warn('master.retry', {
				message: 'Master decision missing, retrying',
				trace: { projectId: this.config.projectId },
				data: { reason: result, attempt },
			});
			await this.runPromptAttempt(pending);
			return;
		}

		log.error('master.failed', {
			message: 'Master decision failed after retry',
			trace: { projectId: this.config.projectId },
			data: { reason: result, elapsedMs },
		});
		this.finalizeDecision(pending, {
			action: 'respond',
			message: 'I had trouble with that. Could you try again?',
		});
	}

	private async promptOnce(content: string, attempt: number): Promise<'ok' | 'timeout' | 'error'> {
		if (!this.session) return 'error';

		let timedOut = false;
		const timeout = setTimeout(() => {
			timedOut = true;
			this.session?.abort().catch(() => {
				// best effort
			});
		}, this.decisionTimeoutMs);

		try {
			log.info('master.prompt_start', {
				message: 'Master calling prompt()',
				trace: { projectId: this.config.projectId },
				data: { attempt },
			});
			await this.session.prompt(content);
			log.info('master.prompt_complete', {
				message: 'Master prompt() completed',
				trace: { projectId: this.config.projectId },
				data: { attempt },
			});
			return timedOut ? 'timeout' : 'ok';
		} catch (error) {
			log.error('master.prompt_failed', {
				message: 'Master prompt failed',
				trace: { projectId: this.config.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { attempt, timedOut },
			});
			return timedOut ? 'timeout' : 'error';
		} finally {
			clearTimeout(timeout);
		}
	}

	private finalizeDecision(
		pending: NonNullable<MasterSession['pendingRequest']>,
		decision: MasterDecision,
	): void {
		if (this.pendingRequest !== pending) return;
		this.pendingRequest = null;
		this.state = 'ready';
		pending.resolve(decision);
	}

	/**
	 * Stop the Master session.
	 */
	async stop(): Promise<void> {
		if (this.state === 'stopped') return;

		if (this.pendingRequest) {
			const pending = this.pendingRequest;
			this.pendingRequest = null;
			pending.reject(new Error('Master session stopped'));
		}

		if (this.session) {
			this.session.abort();
		}

		this.session = null;
		this.state = 'stopped';

		log.info('master.session_stopped', {
			message: 'Master session stopped',
			trace: { projectId: this.config.projectId },
		});
	}

	/**
	 * Restart the Master session.
	 */
	async restart(): Promise<void> {
		await this.stop();
		this.state = 'idle';
		await this.ensureStarted();
	}

	/**
	 * Clear Master conversation history.
	 */
	async reset(): Promise<void> {
		await this.ensureStarted();
		if (!this.session) return;

		if (this.pendingRequest) {
			const pending = this.pendingRequest;
			this.pendingRequest = null;
			this.state = 'ready';
			pending.reject(new Error('Master session reset'));
		}

		await this.session.reset();
		this.state = 'ready';
	}

	/**
	 * Get current session state.
	 */
	getState(): MasterSessionState {
		return this.state;
	}

	/**
	 * Check if session is healthy.
	 */
	isHealthy(): boolean {
		return this.state === 'ready';
	}
}

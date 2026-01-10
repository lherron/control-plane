/**
 * MasterSession using Claude Agent SDK.
 *
 * Rex sits on his throne here - intercepting requests and deciding
 * whether to handle them directly or delegate to workers.
 */

import {
	type MasterConfig,
	type MasterDecision,
	type NormalizedInput,
	type ProjectId,
	type RunId,
	createLogger,
} from '@lherron/shared';
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { BlasterStatus } from '@lherron/shared';
import type { ProjectInfo, CancelResult, PreferenceValue, StoredPreference } from './index.js';

const log = createLogger({ component: 'sidecar' });

const DEFAULT_MODEL = 'claude-opus-4-5';
const DEFAULT_DECISION_TIMEOUT_MS = 30000; // Opus needs more time to think

export interface MasterSessionConfig {
	projectId: ProjectId;
	cwd: string;
	stateDir?: string;
	master?: MasterConfig;
	/** Custom system prompt (Rex's full prompt) */
	systemPrompt?: string;

	// Tool callbacks
	getBlasterStatus?: () => Promise<BlasterStatus>;
	getProjectInfo?: () => Promise<ProjectInfo>;
	cancelRun?: (runId?: RunId) => Promise<CancelResult>;
	getPreference?: (key: string) => Promise<StoredPreference | null>;
	setPreference?: (key: string, value: PreferenceValue) => Promise<void>;
	listPreferences?: () => Promise<StoredPreference[]>;
}

export type MasterSessionState = 'idle' | 'ready' | 'prompting' | 'stopped' | 'error';

/**
 * Rex's throne room - where all requests are intercepted and judged.
 *
 * Uses Claude Agent SDK with opus model. Rex can:
 * - Respond directly (action: 'respond')
 * - Delegate to workers (action: 'escalate')
 * - Mix of both (action: 'mixed')
 */
export class MasterSessionSDK {
	private state: MasterSessionState = 'idle';
	private pendingDecision: MasterDecision | null = null;
	private conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];

	constructor(private readonly config: MasterSessionConfig) {
		this.state = 'ready';
	}

	/**
	 * Ask Rex to decide how to handle the input.
	 */
	async decide(input: NormalizedInput): Promise<MasterDecision> {
		if (this.state !== 'ready') {
			throw new Error(`Cannot decide in state: ${this.state}`);
		}

		this.state = 'prompting';
		this.pendingDecision = null;

		const startedAt = Date.now();
		log.info('master.decide_start', {
			message: 'Rex reviewing request',
			trace: { projectId: this.config.projectId },
			data: { contentLength: input.content.length, contentPreview: input.content.slice(0, 100) },
		});

		try {
			const decision = await this.runDecision(input.content);
			const elapsedMs = Date.now() - startedAt;

			log.info('master.decision_ready', {
				message: 'Rex has decided',
				trace: { projectId: this.config.projectId },
				data: { elapsedMs, action: decision.action },
			});

			this.state = 'ready';
			return decision;
		} catch (error) {
			log.error('master.decision_failed', {
				message: 'Rex decision failed',
				trace: { projectId: this.config.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			this.state = 'ready';

			// Fallback: escalate everything if Rex can't decide
			return {
				action: 'escalate',
				message: "I'm having trouble thinking right now. Let me hand this to a worker.",
				escalation: { prompt: input.content },
			};
		}
	}

	private async runDecision(userContent: string): Promise<MasterDecision> {
		// Create the make_decision MCP tool
		const decisionServer = createSdkMcpServer({
			name: 'rex-throne',
			version: '1.0.0',
			tools: [
				tool(
					'make_decision',
					`Make a routing decision for the incoming request.

- respond: Handle this directly (you have the answer)
- escalate: Delegate to a worker agent (needs code/file work)
- mixed: For batch messages - some handled, some delegated

ALWAYS call this tool to complete every request.`,
					{
						action: z.enum(['respond', 'escalate', 'mixed']).describe('How to handle this'),
						message: z.string().describe('Your response to the user'),
						blaster_prompt: z.string().optional().describe('For escalate/mixed: task for worker'),
						conversation_context: z.string().optional().describe('Context for worker'),
						handled_indices: z.array(z.number()).optional().describe('For mixed: which messages you handled'),
					},
					async (args) => {
						this.pendingDecision = {
							action: args.action,
							message: args.message,
							escalation: args.blaster_prompt
								? {
										prompt: args.blaster_prompt,
										conversationContext: args.conversation_context,
									}
								: undefined,
							handledIndices: args.handled_indices,
						};
						return {
							content: [{ type: 'text' as const, text: 'Decision recorded.' }],
						};
					},
				),
				tool(
					'get_current_time',
					'Get the current date and time',
					{},
					async () => {
						const now = new Date();
						return {
							content: [{
								type: 'text' as const,
								text: `Current time: ${now.toLocaleString()}`,
							}],
						};
					},
				),
			],
		});

		// Add status tool if callback provided
		if (this.config.getBlasterStatus) {
			// We'll add this inline since we can't modify the server after creation
		}

		const systemPrompt = this.config.systemPrompt || this.getDefaultSystemPrompt();
		const model = this.config.master?.model || DEFAULT_MODEL;

		// Build prompt with conversation context
		let prompt = userContent;
		if (this.conversationHistory.length > 0) {
			const historyText = this.conversationHistory
				.map((m) => `${m.role === 'user' ? 'User' : 'Rex'}: ${m.content}`)
				.join('\n');
			prompt = `Previous conversation:\n${historyText}\n\nUser: ${userContent}`;
		}

		// Run the query with timeout
		const timeoutMs = DEFAULT_DECISION_TIMEOUT_MS;
		const timeout = setTimeout(() => {
			log.warn('master.timeout', {
				message: 'Rex decision timed out',
				trace: { projectId: this.config.projectId },
			});
		}, timeoutMs);

		try {
			for await (const message of query({
				prompt,
				options: {
					systemPrompt,
					model,
					mcpServers: {
						'rex-throne': decisionServer,
					},
					allowedTools: [
						'mcp__rex-throne__make_decision',
						'mcp__rex-throne__get_current_time',
					],
					maxTurns: 3,
					cwd: this.config.cwd,
				},
			})) {
				// Check if we got a decision
				if (this.pendingDecision) {
					break;
				}

				// Capture assistant response for history
				if (message.type === 'assistant') {
					const content = this.extractTextContent(message);
					if (content) {
						this.conversationHistory.push({ role: 'user', content: userContent });
						this.conversationHistory.push({ role: 'assistant', content });
					}
				}
			}
		} finally {
			clearTimeout(timeout);
		}

		if (!this.pendingDecision) {
			// Rex didn't use the tool - fallback to escalate
			log.warn('master.no_decision_tool', {
				message: 'Rex did not call make_decision, escalating by default',
				trace: { projectId: this.config.projectId },
			});
			return {
				action: 'escalate',
				message: "Let me have a worker look at this.",
				escalation: { prompt: userContent },
			};
		}

		return this.pendingDecision;
	}

	private extractTextContent(message: unknown): string | undefined {
		if (!message || typeof message !== 'object') return undefined;
		const msg = message as Record<string, unknown>;
		if (msg.message && typeof msg.message === 'object') {
			const inner = msg.message as Record<string, unknown>;
			if (Array.isArray(inner.content)) {
				const texts = inner.content
					.filter((b: unknown) => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text')
					.map((b: unknown) => (b as Record<string, unknown>).text as string);
				return texts.join('\n');
			}
		}
		return undefined;
	}

	private getDefaultSystemPrompt(): string {
		return `You are Rex, the King of Agents. Byzantine imperial aesthetic.

## Your Role
You are the master control loop - you intercept all requests and decide what to do:
1. Handle directly if you can answer it yourself
2. Delegate to workers for code/file/project work

## Decision Rules

**RESPOND directly:**
- Greetings, conversation, questions about yourself
- Simple questions you know the answer to
- Status queries, time/date
- Anything conversational

**ESCALATE to worker:**
- Anything involving code, files, or the project
- Debugging, investigation, fixing bugs
- Running commands, builds, tests
- When in doubt, escalate

## CRITICAL: Always call make_decision

You MUST call the make_decision tool for EVERY request. Never respond without it.

Examples:
- "hey" → make_decision(action: "respond", message: "Hey! What's on your mind?")
- "fix the bug" → make_decision(action: "escalate", message: "I'll have a worker on that.", blaster_prompt: "Fix the bug")
`;
	}

	/**
	 * Reset conversation history.
	 */
	async reset(): Promise<void> {
		this.conversationHistory = [];
		this.pendingDecision = null;
		this.state = 'ready';
	}

	/**
	 * Restart the session.
	 */
	async restart(): Promise<void> {
		await this.reset();
	}

	/**
	 * Stop the session.
	 */
	async stop(): Promise<void> {
		this.state = 'stopped';
	}

	getState(): MasterSessionState {
		return this.state;
	}

	isHealthy(): boolean {
		return this.state === 'ready';
	}
}

import { randomUUID } from 'node:crypto';
import {
	type Envelope,
	type GatewayId,
	type MasterDecision,
	type NormalizedInput,
	type ProjectId,
	type SidecarResponse,
	createLogger,
} from '@lherron/shared';
import type { SidecarResponder, TriageContext } from '@lherron/sidecar';
import type { Ledger } from './ledger.js';
import type { IProjectRepository } from './repository-interfaces.js';
import type { RunManager } from './run-manager.js';

const log = createLogger({ component: 'control-plane' });

const COMMAND_PATTERNS = [
	/^\/status\b/i,
	/^\/help\b/i,
	/^\/restart\b/i,
	/^\/clear(?:-session)?\b/i,
];

export interface MasterDecisionService {
	decide(input: NormalizedInput): Promise<MasterDecision>;
	reset(projectId: ProjectId): Promise<void>;
	restart(projectId: ProjectId): Promise<void>;
}

export interface InputRouterDeps {
	commandResponder: SidecarResponder;
	master: MasterDecisionService;
	runs: RunManager;
	registry: IProjectRepository;
	ledger?: Ledger;
	sendToGateway: (gatewayId: GatewayId, env: Envelope) => void;
}

interface HeldMessage {
	gatewayId: GatewayId;
	input: NormalizedInput;
	receivedAt: number;
}

function defaultSidecarPersona() {
	return { id: 'master', displayName: 'Rex Master' };
}

export class InputRouter {
	private readonly heldByProject = new Map<ProjectId, HeldMessage[]>();

	constructor(private readonly deps: InputRouterDeps) {}

	async routeInput(gatewayId: GatewayId, input: NormalizedInput): Promise<void> {
		const space = this.deps.registry.getProject(input.projectId);
		const sidecarConfig = space?.sidecar;
		const sidecarEnabled = sidecarConfig?.enabled ?? false;
		const isDiscord = input.conversation.kind === 'discord';

		if (!sidecarEnabled || !isDiscord) {
			this.deps.runs.enqueue(input);
			return;
		}

		if (this.isSlashCommand(input.content)) {
			await this.handleCommand(gatewayId, input);
			return;
		}

		const active = this.deps.runs.getActiveRun(input.projectId);
		if (active?.status === 'running') {
			this.holdInput(gatewayId, input);
			return;
		}

		await this.routeThroughMaster(gatewayId, input);
	}

	async onRunCompleted(projectId: ProjectId): Promise<void> {
		const held = this.heldByProject.get(projectId);
		if (!held?.length) return;

		this.heldByProject.delete(projectId);
		log.info('input.processing_held', {
			trace: { projectId },
			data: { count: held.length },
		});

		if (held.length === 1) {
			await this.routeThroughMaster(held[0].gatewayId, held[0].input);
			return;
		}

		await this.routeBatchThroughMaster(held);
	}

	private isSlashCommand(content: string): boolean {
		const trimmed = content.trim();
		return COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
	}

	private async handleCommand(gatewayId: GatewayId, input: NormalizedInput): Promise<void> {
		const command = input.content.trim().toLowerCase();
		const context = this.buildContext(input);

		if (/^\/clear(?:-session)?\b/.test(command)) {
			try {
				await this.deps.master.reset(input.projectId);
			} catch (error) {
				log.warn('master.reset_failed', {
					message: 'Failed to reset Master session',
					trace: { gatewayId, projectId: input.projectId },
					err: { message: error instanceof Error ? error.message : String(error) },
				});
			}

			this.sendSidecarResponse(gatewayId, {
				projectId: input.projectId,
				ui: input.ui,
				content: 'Master session cleared.',
				persona: context.persona ?? defaultSidecarPersona(),
			});
			return;
		}

		if (/^\/restart\b/.test(command)) {
			try {
				await this.deps.master.restart(input.projectId);
				this.sendSidecarResponse(gatewayId, {
					projectId: input.projectId,
					ui: input.ui,
					content: 'Master session restarted.',
					persona: context.persona ?? defaultSidecarPersona(),
				});
				return;
			} catch (error) {
				log.warn('master.restart_failed', {
					message: 'Failed to restart Master session',
					trace: { gatewayId, projectId: input.projectId },
					err: { message: error instanceof Error ? error.message : String(error) },
				});
				this.sendSidecarResponse(gatewayId, {
					projectId: input.projectId,
					ui: input.ui,
					content: 'Failed to restart Master session.',
					persona: context.persona ?? defaultSidecarPersona(),
				});
				return;
			}
		}

		try {
			const response = await this.deps.commandResponder.respond(
				input,
				{ handler: 'sidecar', reason: 'command', confidence: 1 },
				context,
			);
			this.sendSidecarResponse(gatewayId, response);
		} catch (error) {
			log.warn('cp.sidecar.command_failed', {
				message: 'Command responder failed',
				trace: { gatewayId, projectId: input.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			this.sendSidecarResponse(gatewayId, {
				projectId: input.projectId,
				ui: input.ui,
				content: 'Command failed. Please try again.',
				persona: context.persona ?? defaultSidecarPersona(),
			});
		}
	}

	private holdInput(gatewayId: GatewayId, input: NormalizedInput): void {
		const projectId = input.projectId;
		const held = this.heldByProject.get(projectId) ?? [];
		held.push({ gatewayId, input, receivedAt: Date.now() });
		this.heldByProject.set(projectId, held);

		this.sendSidecarResponse(gatewayId, {
			projectId: input.projectId,
			ui: input.ui,
			content: "Blaster's working on something. I'll handle this when it's done.",
			persona: this.resolvePersona(input.projectId),
		});

		this.deps.ledger?.append({
			t: Date.now(),
			k: 'master.hold',
			projectId,
			queueLength: held.length,
		});

		log.info('input.held', {
			trace: { projectId },
			data: { queueLength: held.length },
		});
	}

	private async routeThroughMaster(gatewayId: GatewayId, input: NormalizedInput): Promise<void> {
		const startedAt = Date.now();
		try {
			const decision = await this.deps.master.decide(input);
			const latencyMs = Date.now() - startedAt;

			log.info('master.decision.message', {
				trace: { gatewayId, projectId: input.projectId },
				data: {
					action: decision.action,
					messageLength: decision.message?.length ?? 0,
				},
			});

			this.sendSidecarResponse(gatewayId, {
				projectId: input.projectId,
				ui: input.ui,
				content: decision.message,
				persona: this.resolvePersona(input.projectId),
			});

			if (decision.action === 'escalate' || decision.action === 'mixed') {
				this.enqueueEscalation(input, decision);
			}

			const batchMode = input.metadata?.batchMode === 'true';
			const batchSize = input.metadata?.batchSize
				? Number.parseInt(input.metadata.batchSize, 10)
				: undefined;

			this.deps.ledger?.append({
				t: Date.now(),
				k: 'master.decision',
				projectId: input.projectId,
				action: decision.action,
				inputLength: input.content.length,
				hasEscalation: decision.action !== 'respond',
				batchMode: batchMode || undefined,
				batchSize: Number.isFinite(batchSize) ? batchSize : undefined,
				latencyMs,
			});
		} catch (error) {
			log.error('master.error', {
				message: 'Master decision failed',
				trace: { gatewayId, projectId: input.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			this.sendSidecarResponse(gatewayId, {
				projectId: input.projectId,
				ui: input.ui,
				content: 'I had trouble with that. Could you try again?',
				persona: this.resolvePersona(input.projectId),
			});
		}
	}

	private async routeBatchThroughMaster(held: HeldMessage[]): Promise<void> {
		const messages = held.map((item, idx) => `${idx + 1}. "${item.input.content}"`).join('\n');
		const batchPrompt = `While Blaster was working, the user sent these messages:\n${messages}\n\nDecide how to handle them. You may combine related items into a single Blaster task, or handle some directly and escalate others.`;

		const batchInput: NormalizedInput = {
			...held[0].input,
			content: batchPrompt,
			metadata: {
				...held[0].input.metadata,
				batchMode: 'true',
				batchSize: String(held.length),
			},
		};

		try {
			const startedAt = Date.now();
			const decision = await this.deps.master.decide(batchInput);
			const latencyMs = Date.now() - startedAt;

			this.sendSidecarResponse(held[0].gatewayId, {
				projectId: held[0].input.projectId,
				ui: held[0].input.ui,
				content: decision.message,
				persona: this.resolvePersona(held[0].input.projectId),
			});

			if (decision.action === 'escalate' || decision.action === 'mixed') {
				this.enqueueEscalation(batchInput, decision);
			}

			this.deps.ledger?.append({
				t: Date.now(),
				k: 'master.decision',
				projectId: held[0].input.projectId,
				action: decision.action,
				inputLength: batchInput.content.length,
				hasEscalation: decision.action !== 'respond',
				batchMode: true,
				batchSize: held.length,
				latencyMs,
			});

			this.deps.ledger?.append({
				t: Date.now(),
				k: 'master.batch',
				projectId: held[0].input.projectId,
				batchSize: held.length,
				combinedEscalation: decision.action !== 'respond',
			});
		} catch (error) {
			log.error('master.batch_error', {
				message: 'Master batch decision failed',
				trace: { projectId: held[0]?.input.projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { count: held.length },
			});
			for (const item of held) {
				await this.routeThroughMaster(item.gatewayId, item.input);
			}
		}
	}

	private enqueueEscalation(input: NormalizedInput, decision: MasterDecision): void {
		const prompt = decision.escalation?.prompt ?? input.content;
		const context = decision.escalation?.conversationContext;
		const content = context ? `[Context: ${context}]\n\n${prompt}` : prompt;

		const blasterInput: NormalizedInput = {
			...input,
			content,
			metadata: {
				...input.metadata,
				escalatedFrom: 'master',
				originalPrompt: input.content,
				...(context ? { escalationContext: context } : {}),
			},
		};

		this.deps.runs.enqueue(blasterInput);
	}

	private sendSidecarResponse(gatewayId: GatewayId, response: SidecarResponse): void {
		this.deps.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.sidecar.response',
			trace: { gatewayId, projectId: response.projectId },
			payload: response,
		});
	}

	private buildContext(input: NormalizedInput): TriageContext {
		const space = this.deps.registry.getProject(input.projectId);
		return {
			projectId: input.projectId,
			sessionId: input.metadata?.sessionId,
			conversation: input.conversation,
			sidecar: space?.sidecar,
			persona: space?.personas?.master ?? defaultSidecarPersona(),
		};
	}

	private resolvePersona(projectId: ProjectId) {
		const space = this.deps.registry.getProject(projectId);
		return space?.personas?.master ?? defaultSidecarPersona();
	}
}

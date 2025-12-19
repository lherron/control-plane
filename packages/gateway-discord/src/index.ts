#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@rex/gateway-core';
import {
	BindingsSnapshotSchema,
	ControlPlaneDeleteSchema,
	ControlPlaneRenderSchema,
	ControlPlaneSendSchema,
} from '@rex/protocol';
import type {
	Binding,
	BindingsSnapshot,
	ControlPlaneDelete,
	ControlPlaneRender,
	ControlPlaneSend,
	Envelope,
	GatewayAction,
	GatewayCapabilities,
	NormalizedInput,
	RenderFrame,
	UiHandle,
} from '@rex/shared';
import { createLogger } from '@rex/shared';
import {
	ActionRowBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	Client,
	DiscordAPIError,
	Events,
	GatewayIntentBits,
	type Message,
} from 'discord.js';
import {
	type RenderOptions,
	renderActionsToCustomIds,
	renderFrameToDiscordContent,
	splitIntoChunks,
} from './render.js';

const DEFAULT_MAX_CHARS = 2000;
const DEFAULT_CONSUL_PREFIX = 'cfg/dev/_global';

const log = createLogger({ component: 'gateway-discord' });

/**
 * Classify Discord API errors for logging
 */
function classifyDiscordError(
	error: unknown,
	route: string,
	context: { channelId?: string; uiId?: string },
): void {
	if (error instanceof DiscordAPIError) {
		const baseData = {
			httpStatus: error.status,
			discordCode: error.code,
			route,
			...context,
		};

		if (error.status === 403) {
			log.warn('gw.discord.forbidden', {
				message: `Discord API forbidden: ${error.message}`,
				data: baseData,
			});
		} else if (error.status === 404) {
			log.info('gw.discord.not_found', {
				message: `Discord resource not found: ${error.message}`,
				data: baseData,
			});
		} else if (error.status === 429) {
			log.warn('gw.discord.rate_limited', {
				message: `Discord rate limited: ${error.message}`,
				data: baseData,
			});
		} else if (error.status >= 400 && error.status < 500) {
			log.warn('gw.discord.invalid_request', {
				message: `Discord invalid request: ${error.message}`,
				data: baseData,
			});
		} else if (error.status >= 500) {
			log.error('gw.discord.server_error', {
				message: `Discord server error: ${error.message}`,
				data: baseData,
			});
		}
	}
}

function getConsulValue(key: string): string | undefined {
	const prefix = process.env.REX_CONSUL_PREFIX ?? DEFAULT_CONSUL_PREFIX;
	try {
		const value = execSync(`consul kv get ${prefix}/${key}`, {
			encoding: 'utf-8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		return value || undefined;
	} catch {
		return undefined;
	}
}

function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing required env var: ${name}`);
	return value;
}

function requiredConfig(consulKey: string, envFallback: string): string {
	const value = getConsulValue(consulKey) ?? process.env[envFallback];
	if (!value) throw new Error(`Missing config: consul:${consulKey} or env:${envFallback}`);
	return value;
}

function conversationKey(b: {
	kind: string;
	workspaceId?: string;
	channelId?: string;
	threadId?: string;
}): string {
	return [b.kind, b.workspaceId ?? '', b.channelId ?? '', b.threadId ?? ''].join(':');
}

class BindingIndex {
	private byKey = new Map<string, Binding>();

	replaceAll(bindings: Binding[]): void {
		this.byKey = new Map(bindings.map((b) => [conversationKey(b.conversation), b]));
	}

	getProjectIdFor(conversation: {
		kind: string;
		workspaceId?: string;
		channelId?: string;
		threadId?: string;
	}): string | undefined {
		const exact = this.byKey.get(conversationKey(conversation))?.projectId;
		if (exact) return exact;
		if (!conversation.threadId) return undefined;
		return (
			this.byKey.get(
				conversationKey({
					...conversation,
					threadId: undefined,
				}),
			)?.projectId ?? undefined
		);
	}

	getBoundChannelIds(): Set<string> {
		const channelIds = new Set<string>();
		for (const binding of this.byKey.values()) {
			if (binding.conversation.channelId) {
				channelIds.add(binding.conversation.channelId);
			}
		}
		return channelIds;
	}
}

async function main(): Promise<void> {
	const discordToken = requiredConfig('discord/token', 'DISCORD_TOKEN');
	const cpWsUrl = requiredEnv('REX_CP_WS_URL');
	const authToken = process.env.REX_TOKEN;
	const gatewayId = process.env.REX_GATEWAY_ID ?? `discord-${randomUUID().slice(0, 8)}`;

	log.info('gw.start', {
		message: `Starting gateway ${gatewayId}`,
		trace: { gatewayId },
		data: { kind: 'discord', cpWsUrl },
	});

	// Feature flag: use block-quotes instead of code blocks for prose
	const renderOptions: RenderOptions = {
		useBlockQuotes: process.env.REX_DISCORD_USE_BLOCKQUOTES === '1',
	};

	const capabilities: GatewayCapabilities = {
		supportsEdits: true,
		supportsButtons: true,
		supportsReactions: false,
		maxMessageChars: DEFAULT_MAX_CHARS,
	};

	const ws = new GatewayWsClient({
		url: cpWsUrl,
		hello: { gatewayId, kind: 'discord', capabilities, authToken },
	});

	const client = new Client({
		intents: [
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMessages,
			GatewayIntentBits.MessageContent,
		],
	});

	const bindings = new BindingIndex();
	let sentOnlineMessage = false;
	let bindingsReceived = false;
	let discordReady = false;

	async function maybeSendOnlineMessage(): Promise<void> {
		if (sentOnlineMessage || !bindingsReceived || !discordReady) return;
		sentOnlineMessage = true;
		const boundChannelIds = bindings.getBoundChannelIds();
		for (const channelId of boundChannelIds) {
			try {
				const channel = await client.channels.fetch(channelId);
				if (channel?.isTextBased() && 'send' in channel) {
					await channel.send('Coming online');
				}
			} catch (err) {
				classifyDiscordError(err, 'send', { channelId });
			}
		}
	}

	ws.on('cp.bindings.snapshot', async (env: Envelope) => {
		const payload = BindingsSnapshotSchema.parse(env.payload) as BindingsSnapshot;
		bindings.replaceAll(payload.bindings);
		log.info('gw.bindings.snapshot', {
			message: `Received ${payload.bindings.length} bindings`,
			trace: { gatewayId },
			data: {
				count: payload.bindings.length,
				boundChannelCount: bindings.getBoundChannelIds().size,
			},
		});
		bindingsReceived = true;
		await maybeSendOnlineMessage();
	});

	ws.on('cp.render', async (env: Envelope) => {
		const payload = ControlPlaneRenderSchema.parse(env.payload) as ControlPlaneRender;
		const { ui, frame, mustAck } = payload;

		log.debug('gw.render.received', {
			message: `Render received: ${frame.phase}`,
			trace: { gatewayId, projectId: frame.projectId, runId: frame.runId, uiId: ui.id },
			data: { phase: frame.phase, mustAck },
		});

		try {
			const result = await renderToDiscord(
				client,
				ui,
				frame,
				capabilities.maxMessageChars,
				renderOptions,
			);
			log.info('gw.discord.render.ok', {
				message: `Render success: ${frame.phase}`,
				trace: { gatewayId, projectId: frame.projectId, runId: frame.runId, uiId: ui.id },
				data: {
					phase: frame.phase,
					chunks: result.chunks,
					edited: result.edited,
					sentExtraCount: result.sentExtraCount,
				},
			});
			if (mustAck) {
				ws.send('cp.ack', { ackOf: env.id });
				log.debug('gw.ack.sent', {
					message: 'Ack sent',
					trace: { gatewayId, projectId: frame.projectId, runId: frame.runId, uiId: ui.id },
					data: { ackOf: env.id },
				});
			}
		} catch (error) {
			log.error('gw.discord.render.fail', {
				message: 'Render failed',
				trace: { gatewayId, projectId: frame.projectId, runId: frame.runId, uiId: ui.id },
				data: { phase: frame.phase },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			const channelId = ui.kind === 'message' ? ui.channelId : undefined;
			classifyDiscordError(error, 'edit', { channelId, uiId: ui.id });
		}
	});

	ws.on('cp.send', async (env: Envelope) => {
		const payload = ControlPlaneSendSchema.parse(env.payload) as ControlPlaneSend;
		const { channelId, threadId, content } = payload;
		const targetId = threadId ?? channelId;
		try {
			const channel = await client.channels.fetch(targetId);
			if (channel?.isTextBased() && 'send' in channel) {
				await channel.send(content);
				log.info('gw.discord.send.ok', {
					message: `Sent message to ${targetId}`,
					trace: { gatewayId },
					data: { channelId, threadId, targetId, len: content.length },
				});
			} else {
				log.warn('gw.discord.send.fail', {
					message: `Channel ${targetId} not found or not sendable`,
					trace: { gatewayId },
					data: { channelId, threadId, targetId },
				});
			}
		} catch (error) {
			log.error('gw.discord.send.fail', {
				message: 'Send failed',
				trace: { gatewayId },
				data: { channelId, threadId, targetId, len: content.length },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			classifyDiscordError(error, 'send', { channelId: targetId });
		}
	});

	ws.on('cp.delete', async (env: Envelope) => {
		const payload = ControlPlaneDeleteSchema.parse(env.payload) as ControlPlaneDelete;
		const { ui } = payload;
		if (ui.kind !== 'message' || !ui.channelId) return;
		try {
			const channel = await client.channels.fetch(ui.channelId);
			if (channel?.isTextBased() && 'messages' in channel) {
				const message = await channel.messages.fetch(ui.id);
				if (message) {
					await message.delete();
					log.info('gw.discord.delete.ok', {
						message: `Deleted message ${ui.id}`,
						trace: { gatewayId },
						data: { channelId: ui.channelId, uiId: ui.id },
					});
				}
			}
		} catch (error) {
			log.error('gw.discord.delete.fail', {
				message: 'Delete failed',
				trace: { gatewayId },
				data: { channelId: ui.channelId, uiId: ui.id },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			classifyDiscordError(error, 'delete', { channelId: ui.channelId, uiId: ui.id });
		}
	});

	ws.on('open', () => {
		log.info('gw.ws.open', {
			message: 'WebSocket connected',
			trace: { gatewayId },
		});
		ws.send('gateway.bindings.list', {});
	});

	ws.on('error', (err) => {
		log.error('gw.ws.error', {
			message: 'WebSocket error',
			trace: { gatewayId },
			err: { message: err instanceof Error ? err.message : String(err) },
		});
	});

	ws.on('close', ({ code, reason }) => {
		log.info('gw.ws.close', {
			message: `WebSocket closed: ${code} ${reason}`,
			trace: { gatewayId },
			data: { code, reason },
		});
	});

	log.info('gw.ws.connect_attempt', {
		message: `Connecting to ${cpWsUrl}`,
		trace: { gatewayId },
		data: { url: cpWsUrl },
	});
	await ws.connect();

	client.once(Events.ClientReady, async () => {
		log.info('gw.ready', {
			message: `Discord ready as ${client.user?.tag}`,
			trace: { gatewayId },
			data: { discordUserTag: client.user?.tag },
		});
		discordReady = true;
		await maybeSendOnlineMessage();
	});

	client.on(Events.MessageCreate, async (message) => {
		if (!message.guildId) {
			log.debug('gw.discord.msg.ignored', {
				message: 'Ignored DM message',
				trace: { gatewayId },
				data: { reason: 'dm', authorId: message.author.id },
			});
			return;
		}
		if (message.author.bot) {
			return; // Don't log bot messages to avoid noise
		}

		const trimmed = message.content.trim();
		const commandText = trimmed.startsWith('/rex') ? trimmed.slice('/rex'.length).trim() : null;
		const commandParts = commandText ? commandText.split(/\s+/).filter(Boolean) : [];
		const command =
			commandParts.length > 0
				? { name: commandParts[0], args: commandParts.slice(1).join(' ') || undefined }
				: undefined;

		const convo = {
			kind: 'discord' as const,
			workspaceId: message.guildId,
			channelId: message.channel.isThread()
				? (message.channel.parentId ?? message.channelId)
				: message.channelId,
			threadId: message.channel.isThread() ? message.channelId : undefined,
			userId: message.author.id,
		};

		log.debug('gw.discord.msg.received', {
			message: 'Discord message received',
			trace: { gatewayId },
			data: {
				guildId: message.guildId,
				channelId: convo.channelId,
				threadId: convo.threadId,
				authorId: message.author.id,
				messageId: message.id,
				len: message.content.length,
				attachmentCount: message.attachments.size,
				isCommand: !!command,
			},
		});

		const projectId = bindings.getProjectIdFor(convo);
		if (!projectId) {
			log.warn('gw.binding.miss', {
				message: 'No binding found for channel',
				trace: { gatewayId },
				data: {
					conversationKey: conversationKey(convo),
					guildId: message.guildId,
					channelId: convo.channelId,
					threadId: convo.threadId,
				},
			});
			await message.reply(
				'No project is bound to this channel/thread. Use the rex CLI to create a binding.',
			);
			return;
		}

		log.debug('gw.binding.hit', {
			message: `Bound to project ${projectId}`,
			trace: { gatewayId, projectId },
			data: {
				conversationKey: conversationKey(convo),
				matched: convo.threadId ? 'thread' : 'channel',
			},
		});

		// Truncate prompt for display
		const promptPreview =
			message.content.length > 100 ? `${message.content.slice(0, 100)}…` : message.content;
		const channel = message.channel;
		const initialMsg = await channel.send(`⏳ **Processing:** ${promptPreview}`);
		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: initialMsg.id,
			channelId: initialMsg.channelId,
			threadId: message.channel.isThread() ? message.channelId : undefined,
		};

		log.debug('gw.discord.msg.placeholder_sent', {
			message: 'Placeholder message sent',
			trace: { gatewayId, projectId },
			data: { uiId: ui.id, channelId: ui.channelId, threadId: ui.threadId },
		});

		const input: NormalizedInput = {
			gatewayId,
			conversation: convo,
			projectId,
			ui,
			content: message.content,
			inputKind: command ? 'command' : 'message',
			command,
			attachments: message.attachments.map((a) => ({
				kind: 'url',
				url: a.url,
				filename: a.name ?? undefined,
				contentType: a.contentType ?? undefined,
				sizeBytes: a.size ?? undefined,
			})),
			receivedAt: Date.now(),
		};

		ws.send('gateway.input', { input });
		log.info('gw.input.sent', {
			message: 'Input sent to control plane',
			trace: { gatewayId, projectId },
			data: {
				uiId: ui.id,
				inputKind: input.inputKind,
				len: input.content.length,
				attachmentCount: input.attachments?.length ?? 0,
			},
		});
	});

	client.on(Events.InteractionCreate, async (interaction) => {
		if (!interaction.isButton()) return;
		const button = interaction as ButtonInteraction;
		if (!button.customId.startsWith('rex:')) return;

		const parts = button.customId.split(':');
		if (parts.length < 4) return;

		const projectId = parts[1];
		const runId = parts[2];
		const actionId = parts.slice(3).join(':');

		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: button.message.id,
			channelId: button.channelId,
		};

		log.debug('gw.discord.action.received', {
			message: `Button action: ${actionId}`,
			trace: { gatewayId, projectId, runId, uiId: ui.id },
			data: { customId: button.customId, userId: button.user.id },
		});

		const action: GatewayAction = {
			gatewayId,
			projectId,
			runId,
			ui,
			actionId,
			actor: { userId: button.user.id, display: button.user.username },
			at: Date.now(),
		};

		ws.send('gateway.action', action, { runId });
		log.info('gw.action.sent', {
			message: `Action sent: ${actionId}`,
			trace: { gatewayId, projectId, runId, uiId: ui.id },
			data: { actionId },
		});

		try {
			await button.deferUpdate();
			log.debug('gw.discord.action.defer_ok', {
				message: 'Deferred button update',
				trace: { gatewayId, projectId, runId },
			});
		} catch (error) {
			log.warn('gw.discord.action.defer_fail', {
				message: 'Failed to defer button update',
				trace: { gatewayId, projectId, runId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		}
	});

	await client.login(discordToken);
}

interface RenderResult {
	chunks: number;
	edited: boolean;
	sentExtraCount: number;
}

async function renderToDiscord(
	client: Client,
	ui: UiHandle,
	frame: RenderFrame,
	maxChars: number,
	options: RenderOptions = {},
): Promise<RenderResult> {
	if (ui.kind !== 'message') return { chunks: 0, edited: false, sentExtraCount: 0 };
	if (!ui.channelId) return { chunks: 0, edited: false, sentExtraCount: 0 };
	const channel = await client.channels.fetch(ui.channelId);
	if (!channel || !channel.isTextBased() || !('send' in channel)) {
		return { chunks: 0, edited: false, sentExtraCount: 0 };
	}

	// Try to fetch existing message, but don't fail if it doesn't exist
	let message: Message | null = null;
	try {
		message = (await channel.messages.fetch(ui.id)) as Message | null;
	} catch {
		// Message doesn't exist (e.g., test/injected run) - we'll send new messages instead
	}

	const actions = renderActionsToCustomIds(frame.projectId, frame.runId, frame.actions);

	// Helper to build button components
	const buildComponents = () =>
		actions.length > 0
			? [
					new ActionRowBuilder<ButtonBuilder>().addComponents(
						actions.map(({ action, customId }) => {
							const style = action.kind === 'deny' ? ButtonStyle.Danger : ButtonStyle.Primary;
							return new ButtonBuilder()
								.setCustomId(customId)
								.setLabel(action.label)
								.setStyle(style);
						}),
					),
				]
			: [];

	// Permission frames: render as a single message without chunking
	if (frame.phase === 'permission') {
		const content = renderFrameToDiscordContent(frame, maxChars);
		// Truncate if needed, but keep it as one message
		const truncatedContent =
			content.length > maxChars ? `${content.slice(0, maxChars - 3)}...` : content;

		if (message) {
			await message.edit({ content: truncatedContent, components: buildComponents() });
			return { chunks: 1, edited: true, sentExtraCount: 0 };
		}
		await channel.send({ content: truncatedContent, components: buildComponents() });
		return { chunks: 1, edited: false, sentExtraCount: 0 };
	}

	// Normal frames: use chunking logic
	const fullContent = renderFrameToDiscordContent(frame, maxChars);
	const chunks = splitIntoChunks(fullContent, maxChars, options);

	// Helper to build button components for chunked messages
	// Always put buttons on FIRST chunk (the editable message) so they get updated on re-render
	const buildChunkComponents = (isFirst: boolean) => (isFirst ? buildComponents() : []);

	if (message) {
		// Edit existing message with first chunk (including buttons), send rest as new messages
		const firstChunk = chunks[0] || '';
		await message.edit({ content: firstChunk, components: buildChunkComponents(true) });

		for (let i = 1; i < chunks.length; i++) {
			await channel.send({ content: chunks[i] });
		}
		return { chunks: chunks.length, edited: true, sentExtraCount: chunks.length - 1 };
	}
	// No existing message - send first chunk with buttons, rest without
	for (let i = 0; i < chunks.length; i++) {
		await channel.send({ content: chunks[i], components: buildChunkComponents(i === 0) });
	}
	return { chunks: chunks.length, edited: false, sentExtraCount: chunks.length - 1 };
}

main().catch((error) => {
	log.error('gw.fatal', {
		message: 'Fatal gateway error',
		err: {
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		},
	});
	process.exit(1);
});

#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@rex/gateway-core';
import { BindingsSnapshotSchema, ControlPlaneRenderSchema, ControlPlaneSendSchema } from '@rex/protocol';
import type {
	Binding,
	BindingsSnapshot,
	ControlPlaneRender,
	ControlPlaneSend,
	Envelope,
	GatewayAction,
	GatewayCapabilities,
	NormalizedInput,
	RenderFrame,
	UiHandle,
} from '@rex/shared';
import {
	ActionRowBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	Client,
	Events,
	GatewayIntentBits,
	type Message,
} from 'discord.js';
import { renderActionsToCustomIds, renderFrameToDiscordContent, splitIntoChunks } from './render.js';

const DEFAULT_MAX_CHARS = 2000;
const DEFAULT_CONSUL_PREFIX = 'cfg/dev/_global';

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
}

async function main(): Promise<void> {
	const discordToken = requiredConfig('discord/token', 'DISCORD_TOKEN');
	const cpWsUrl = requiredEnv('REX_CP_WS_URL');
	const authToken = process.env.REX_TOKEN;
	const gatewayId = process.env.REX_GATEWAY_ID ?? `discord-${randomUUID().slice(0, 8)}`;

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

	ws.on('cp.bindings.snapshot', (env: Envelope) => {
		const payload = BindingsSnapshotSchema.parse(env.payload) as BindingsSnapshot;
		bindings.replaceAll(payload.bindings);
	});

	ws.on('cp.render', async (env: Envelope) => {
		const payload = ControlPlaneRenderSchema.parse(env.payload) as ControlPlaneRender;
		const { ui, frame, mustAck } = payload;
		try {
			await renderToDiscord(client, ui, frame, capabilities.maxMessageChars);
			if (mustAck) ws.send('cp.ack', { ackOf: env.id });
		} catch (error) {
			console.error('[gateway-discord] render failed:', error);
		}
	});

	ws.on('cp.send', async (env: Envelope) => {
		const payload = ControlPlaneSendSchema.parse(env.payload) as ControlPlaneSend;
		const { channelId, threadId, content } = payload;
		try {
			const targetId = threadId ?? channelId;
			const channel = await client.channels.fetch(targetId);
			if (channel && channel.isTextBased() && 'send' in channel) {
				await channel.send(content);
				console.log(`[gateway-discord] sent message to ${targetId}`);
			} else {
				console.error(`[gateway-discord] channel ${targetId} not found or not sendable`);
			}
		} catch (error) {
			console.error('[gateway-discord] send failed:', error);
		}
	});

	ws.on('open', () => {
		ws.send('gateway.bindings.list', {});
	});

	await ws.connect();

	client.once(Events.ClientReady, async () => {
		console.log(`[gateway-discord] ready as ${client.user?.tag} (gatewayId=${gatewayId})`);

		// Send "Coming online" message to all "rex" channels
		for (const guild of client.guilds.cache.values()) {
			const rexChannel = guild.channels.cache.find(
				(ch) => ch.name === 'rex' && ch.isTextBased(),
			);
			if (rexChannel && rexChannel.isTextBased()) {
				try {
					await rexChannel.send('Coming online');
				} catch (err) {
					console.error(`[gateway-discord] failed to send online message to ${guild.name}:`, err);
				}
			}
		}
	});

	client.on(Events.MessageCreate, async (message) => {
		if (!message.guildId) return;
		if (message.author.bot) return;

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

		const projectId = bindings.getProjectIdFor(convo);
		if (!projectId) {
			await message.reply(
				'No project is bound to this channel/thread. Use the rex CLI to create a binding.',
			);
			return;
		}

		const reply = await message.reply('⏳ queued…');
		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: reply.id,
			channelId: reply.channelId,
			threadId: message.channel.isThread() ? message.channelId : undefined,
		};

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
		await button.deferUpdate();
	});

	await client.login(discordToken);
}

async function renderToDiscord(
	client: Client,
	ui: UiHandle,
	frame: RenderFrame,
	maxChars: number,
): Promise<void> {
	if (ui.kind !== 'message') return;
	if (!ui.channelId) return;
	const channel = await client.channels.fetch(ui.channelId);
	if (!channel || !channel.isTextBased() || !('send' in channel)) return;

	// Try to fetch existing message, but don't fail if it doesn't exist
	let message: Message | null = null;
	try {
		message = (await channel.messages.fetch(ui.id)) as Message | null;
	} catch {
		// Message doesn't exist (e.g., test/injected run) - we'll send new messages instead
	}

	const fullContent = renderFrameToDiscordContent(frame, maxChars);
	const chunks = splitIntoChunks(fullContent, maxChars);
	const actions = renderActionsToCustomIds(frame.projectId, frame.runId, frame.actions);

	// Helper to build button components
	const buildComponents = (isLast: boolean) =>
		isLast && actions.length > 0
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

	if (message) {
		// Edit existing message with first chunk, send rest as new messages
		const firstChunk = chunks[0] || '';
		const isOnlyChunk = chunks.length === 1;
		await message.edit({ content: firstChunk, components: buildComponents(isOnlyChunk) });

		for (let i = 1; i < chunks.length; i++) {
			const isLastChunk = i === chunks.length - 1;
			await channel.send({ content: chunks[i], components: buildComponents(isLastChunk) });
		}
	} else {
		// No existing message - send all chunks as new messages
		for (let i = 0; i < chunks.length; i++) {
			const isLastChunk = i === chunks.length - 1;
			await channel.send({ content: chunks[i], components: buildComponents(isLastChunk) });
		}
	}
}

main().catch((error) => {
	console.error('[gateway-discord] fatal:', error);
	process.exit(1);
});

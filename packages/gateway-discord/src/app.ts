import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@lherron/gateway-core';
import {
	type BindingsSnapshot,
	BindingsSnapshotSchema,
	type ControlPlaneDelete,
	ControlPlaneDeleteSchema,
	type ControlPlaneSend,
	ControlPlaneSendSchema,
	type Envelope,
	type GatewayCapabilities,
	type UiHandle,
	createLogger,
} from '@lherron/shared';
import {
	ActionRowBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	Client,
	Events,
	GatewayIntentBits,
} from 'discord.js';
import { createDiscordAttachments, fetchMediaAttachments } from './attachments.js';
import { BindingIndex, conversationKey } from './bindings.js';
import { DEFAULT_MAX_CHARS, requiredEnv } from './config.js';
import { ConsulClient, optionalConfig } from './consul.js';
import { classifyDiscordError } from './discord-errors.js';
import {
	type RenderOptions,
	extractImagesFromFrame,
	extractMediaRefsFromFrame,
	renderActionsToCustomIds,
	renderFrameToDiscordContent,
	splitIntoChunks,
} from './render.js';
import { SessionEventsManager } from './session-events-manager.js';

export const log = createLogger({ component: 'gateway-discord' });

export async function startGateway(): Promise<void> {
	const consul = new ConsulClient();
	const botToken =
		(await optionalConfig(consul, 'discord/token', 'DISCORD_TOKEN')) ??
		(await optionalConfig(consul, 'discord/blaster_token', 'DISCORD_BLASTER_TOKEN'));
	if (!botToken) {
		throw new Error('Missing config: bot token not set (DISCORD_TOKEN or DISCORD_BLASTER_TOKEN)');
	}
	const cpWsUrl = requiredEnv('CP_WS_URL');
	const authToken = process.env.CP_TOKEN;
	const gatewayId = process.env.CP_GATEWAY_ID ?? `discord-${randomUUID().slice(0, 8)}`;

	log.info('gw.start', {
		message: `Starting gateway ${gatewayId}`,
		trace: { gatewayId },
		data: { kind: 'discord', cpWsUrl },
	});

	const renderOptions: RenderOptions = {
		useBlockQuotes: process.env.CP_DISCORD_USE_BLOCKQUOTES === '1',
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
		autoReconnect: true,
	});

	const bot = new Client({
		intents: [
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMessages,
			GatewayIntentBits.MessageContent,
		],
	});

	const bindings = new BindingIndex();
	let sentOnlineMessage = false;
	let bindingsReceived = false;
	let botReady = false;

	const runMessages = new Map<
		string,
		{
			channelId: string;
			messageId: string;
			verbose: boolean;
			extraMessageIds: string[];
			lastContent: string[];
		}
	>();
	const runDeferred = new Map<
		string,
		{ channelId: string; uiId: string; inputContent: string; verbose: boolean }
	>();

	const pendingMessages = new Map<
		string,
		Array<{
			messageId: string;
			channelId: string;
			inputContent: string;
			verbose: boolean;
			deleteTimer?: NodeJS.Timeout;
		}>
	>();
	const PENDING_PLACEHOLDER_TTL_MS = 3000;
	const schedulePendingCleanup = (
		projectId: string,
		entry: { messageId: string; deleteTimer?: NodeJS.Timeout },
	): void => {
		if (entry.deleteTimer) return;
		entry.deleteTimer = setTimeout(() => {
			void (async () => {
				const pending = pendingMessages.get(projectId);
				if (!pending) return;
				const idx = pending.findIndex((p) => p.messageId === entry.messageId);
				if (idx < 0) return;
				pending.splice(idx, 1);
				if (pending.length === 0) pendingMessages.delete(projectId);
			})();
		}, PENDING_PLACEHOLDER_TTL_MS);
	};

	const lastRenderTime = new Map<string, number>();
	const RENDER_THROTTLE_MS = 5000;

	const renderQueues = new Map<string, Promise<void>>();
	const queueRender = (runId: string, renderFn: () => Promise<void>): void => {
		const prev = renderQueues.get(runId) ?? Promise.resolve();
		const next = prev.then(renderFn).catch((err) => {
			log.error('gw.session.render.queue_error', {
				message: `Queued render error for ${runId}`,
				trace: { gatewayId, runId },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
		});
		renderQueues.set(runId, next);
	};

	const deleteMessage = async (ui: UiHandle): Promise<boolean> => {
		if (ui.kind !== 'message' || !ui.channelId) return false;
		try {
			const channel = await bot.channels.fetch(ui.channelId);
			if (!channel?.isTextBased() || !('messages' in channel)) return false;
			const message = await channel.messages.fetch(ui.id);
			if (!message) return false;
			await message.delete();
			return true;
		} catch {
			return false;
		}
	};

	const sessionEventsManager = new SessionEventsManager(
		ws,
		gatewayId,
		(projectId, runId, frame, run) => {
			const now = Date.now();
			const lastTime = lastRenderTime.get(runId) ?? 0;
			const skipThrottle =
				frame.phase === 'final' || frame.phase === 'error' || frame.phase === 'permission';
			if (!skipThrottle && now - lastTime < RENDER_THROTTLE_MS) {
				return;
			}
			lastRenderTime.set(runId, now);
			if (frame.phase === 'final' || frame.phase === 'error') {
				lastRenderTime.delete(runId);
			}

			queueRender(runId, async () => {
				const runMessage = runMessages.get(runId);
				const deferred = runDeferred.get(runId);
				log.info('gw.session.render', {
					message: `Render: ${frame.phase}`,
					trace: { gatewayId, projectId, runId },
					data: {
						phase: frame.phase,
						assistantMsgLen: run.assistantMessage?.length ?? 0,
						assistantMsgPreview: run.assistantMessage?.slice(0, 50),
						toolCount: run.toolExecutions?.length ?? 0,
						tools: run.toolExecutions
							?.map((t) => `${t.toolName}:${t.status}:out=${t.output?.length ?? 0}`)
							.join(','),
					},
				});
				let existing = runMessage;
				if (!existing && deferred) {
					// Reuse the placeholder message that was already sent on input
					existing = {
						channelId: deferred.channelId,
						messageId: deferred.uiId,
						verbose: deferred.verbose,
						extraMessageIds: [],
						lastContent: [],
					};
					runMessages.set(runId, existing);
					runDeferred.delete(runId);

					log.info('gw.session.render.reused_placeholder', {
						message: `Reusing placeholder message for run ${runId}`,
						trace: { gatewayId, projectId, runId },
						data: { channelId: deferred.channelId, messageId: deferred.uiId },
					});
				}
				if (!existing) {
					const channelId = bindings.getChannelForProject(projectId);
					if (!channelId) {
						log.warn('gw.session.render.no_channel', {
							message: `No bound channel for project ${projectId}`,
							trace: { gatewayId, projectId, runId },
						});
						return;
					}

					try {
						const channel = await bot.channels.fetch(channelId);
						if (!channel?.isTextBased() || !('send' in channel)) {
							log.warn('gw.session.render.channel_not_sendable', {
								message: `Channel ${channelId} not sendable`,
								trace: { gatewayId, projectId, runId },
							});
							return;
						}

						const truncatedInput =
							run.inputContent.length > 80 ? `${run.inputContent.slice(0, 80)}…` : run.inputContent;
						const initialMsg = await channel.send(`⚡ **External run:** ${truncatedInput}`);

						existing = {
							channelId,
							messageId: initialMsg.id,
							verbose: true, // External runs default to verbose output
							extraMessageIds: [],
							lastContent: [],
						};
						runMessages.set(runId, existing);

						log.info('gw.session.render.created_external', {
							message: `Created message for external run ${runId}`,
							trace: { gatewayId, projectId, runId },
							data: { channelId, messageId: initialMsg.id },
						});
					} catch (error) {
						log.error('gw.session.render.create_failed', {
							message: `Failed to create message for external run ${runId}`,
							trace: { gatewayId, projectId, runId },
							err: { message: error instanceof Error ? error.message : String(error) },
						});
						return;
					}
				}

				try {
					const isVerboseRun = existing.verbose;
					if (!isVerboseRun && (frame.phase === 'queued' || frame.phase === 'progress')) {
						log.debug('gw.session.render.skipped_quiet', {
							message: `Skipping ${frame.phase} render for quiet binding`,
							trace: { gatewayId, projectId, runId },
						});
						return;
					}
					const channel = await bot.channels.fetch(existing.channelId);
					if (!channel?.isTextBased() || !('messages' in channel) || !('send' in channel)) return;

					const message = await channel.messages.fetch(existing.messageId);
					if (!message) return;

					const actions = renderActionsToCustomIds(projectId, runId, frame.actions);
					const renderFinalAssistantOnly =
						!isVerboseRun &&
						frame.phase === 'final' &&
						typeof run.assistantMessage === 'string' &&
						run.assistantMessage.trim().length > 0;
					const fullContent = renderFinalAssistantOnly
						? (run.assistantMessage ?? '')
						: renderFrameToDiscordContent(frame, capabilities.maxMessageChars);
					const chunks = splitIntoChunks(fullContent, capabilities.maxMessageChars, renderOptions);

					const imageAttachments = renderFinalAssistantOnly ? [] : extractImagesFromFrame(frame);
					const mediaRefs = renderFinalAssistantOnly ? [] : extractMediaRefsFromFrame(frame);
					const mediaFiles = await fetchMediaAttachments(mediaRefs, authToken);
					const discordFiles = [...createDiscordAttachments(imageAttachments), ...mediaFiles];

					log.info('gw.session.render.content', {
						message: `Render content for run ${runId}`,
						trace: { gatewayId, projectId, runId },
						data: {
							fullContentLen: fullContent.length,
							fullContentPreview: fullContent.slice(0, 500),
							chunksCount: chunks.length,
							chunk0Len: chunks[0]?.length,
							chunk1Len: chunks[1]?.length,
							chunk2Len: chunks[2]?.length,
							chunk3Len: chunks[3]?.length,
							imageCount: imageAttachments.length,
							mediaCount: mediaRefs.length,
							verbose: isVerboseRun,
							finalAssistantOnly: renderFinalAssistantOnly,
						},
					});

					const buildComponents = () =>
						actions.length > 0
							? [
									new ActionRowBuilder<ButtonBuilder>().addComponents(
										actions.map(({ action, customId }) => {
											const style =
												action.kind === 'deny' ? ButtonStyle.Danger : ButtonStyle.Primary;
											return new ButtonBuilder()
												.setCustomId(customId)
												.setLabel(action.label)
												.setStyle(style);
										}),
									),
								]
							: [];

					const primaryContent = chunks[0] || '...';
					const primaryHasFiles = chunks.length === 1 && discordFiles.length > 0;
					const primaryChanged = primaryContent !== existing.lastContent[0];
					let skippedEdits = 0;
					if (primaryChanged || primaryHasFiles) {
						await message.edit({
							content: primaryContent,
							// biome-ignore lint/suspicious/noExplicitAny: discord.js type incompatibility workaround
							components: buildComponents() as any,
							files: primaryHasFiles ? discordFiles : undefined,
						});
					} else {
						skippedEdits++;
					}

					const extraChunks = chunks.slice(1);
					const existingExtraIds = existing.extraMessageIds || [];

					const newExtraIds: string[] = [];
					for (let i = 0; i < extraChunks.length; i++) {
						const isLastChunk = i === extraChunks.length - 1;
						const filesToAttach = isLastChunk && discordFiles.length > 0 ? discordFiles : undefined;
						const chunkContent = extraChunks[i];
						const chunkChanged = chunkContent !== existing.lastContent[i + 1];

						if (i < existingExtraIds.length) {
							try {
								const extraMsg = await channel.messages.fetch(existingExtraIds[i]);
								if (extraMsg) {
									if (chunkChanged || filesToAttach) {
										await extraMsg.edit({ content: chunkContent, files: filesToAttach });
									} else {
										skippedEdits++;
									}
									newExtraIds.push(existingExtraIds[i]);
								}
							} catch {
								const newMsg = await channel.send({
									content: chunkContent,
									files: filesToAttach,
								});
								newExtraIds.push(newMsg.id);
							}
						} else {
							const newMsg = await channel.send({ content: chunkContent, files: filesToAttach });
							newExtraIds.push(newMsg.id);
						}
					}

					for (let i = extraChunks.length; i < existingExtraIds.length; i++) {
						try {
							const extraMsg = await channel.messages.fetch(existingExtraIds[i]);
							if (extraMsg) await extraMsg.delete();
						} catch {
							// ignore
						}
					}

					existing.extraMessageIds = newExtraIds;
					existing.lastContent = chunks;

					log.debug('gw.session.render.ok', {
						message: `Session event render for run ${runId}`,
						trace: { gatewayId, projectId, runId },
						data: {
							phase: frame.phase,
							chunks: chunks.length,
							extraMsgs: newExtraIds.length,
							skippedEdits,
						},
					});
				} catch (error) {
					log.error('gw.session.render.fail', {
						message: `Failed to render session event for run ${runId}`,
						trace: { gatewayId, projectId, runId },
						err: { message: error instanceof Error ? error.message : String(error) },
					});
				}
			});
		},
		(projectId, runId, inputContent) => {
			log.info('gw.session.run_queued', {
				message: `Run queued callback: ${runId}`,
				trace: { gatewayId, projectId, runId },
				data: { inputContent, pendingCount: pendingMessages.get(projectId)?.length ?? 0 },
			});
			const pending = pendingMessages.get(projectId);
			if (!pending || pending.length === 0) {
				log.info('gw.session.run_queued.no_pending', {
					message: `No pending message for run ${runId}`,
					trace: { gatewayId, projectId, runId },
				});
				return;
			}

			const matchIdx = pending.findIndex((p) => p.inputContent === inputContent);
			if (matchIdx >= 0) {
				const matched = pending.splice(matchIdx, 1)[0];
				if (matched.deleteTimer) clearTimeout(matched.deleteTimer);
				runDeferred.set(runId, {
					channelId: matched.channelId,
					uiId: matched.messageId,
					inputContent,
					verbose: matched.verbose,
				});
				log.info('gw.session.run_queued.matched', {
					message: `Associated run ${runId} with message ${matched.messageId}`,
					trace: { gatewayId, projectId, runId },
					data: { channelId: matched.channelId, messageId: matched.messageId },
				});
			} else {
				const oldest = pending.shift();
				if (!oldest) return;
				if (oldest.deleteTimer) clearTimeout(oldest.deleteTimer);
				runDeferred.set(runId, {
					channelId: oldest.channelId,
					uiId: oldest.messageId,
					inputContent,
					verbose: oldest.verbose,
				});
				log.info('gw.session.run_queued.fifo', {
					message: `FIFO associated run ${runId} with message ${oldest.messageId}`,
					trace: { gatewayId, projectId, runId },
					data: { channelId: oldest.channelId, messageId: oldest.messageId },
				});
			}
		},
	);

	async function maybeSendOnlineMessage(): Promise<void> {
		if (sentOnlineMessage || !bindingsReceived || !botReady) return;
		sentOnlineMessage = true;
		const boundChannelIds = bindings.getBoundChannelIds();
		for (const channelId of boundChannelIds) {
			try {
				const channel = await bot.channels.fetch(channelId);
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

		const projectIds = new Set(payload.bindings.map((b) => b.projectId));
		for (const projectId of projectIds) {
			sessionEventsManager.subscribe(projectId);
		}

		bindingsReceived = true;
		await maybeSendOnlineMessage();
	});

	ws.on('cp.send', async (env: Envelope) => {
		const payload = ControlPlaneSendSchema.parse(env.payload) as ControlPlaneSend;
		const { channelId, threadId, content } = payload;
		const targetId = threadId ?? channelId;
		try {
			const channel = await bot.channels.fetch(targetId);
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
		const deleted = await deleteMessage(ui);
		if (deleted) {
			log.info('gw.discord.delete.ok', {
				message: `Deleted message ${ui.id}`,
				trace: { gatewayId },
				data: { channelId: ui.kind === 'message' ? ui.channelId : undefined, uiId: ui.id },
			});
			return;
		}
		log.warn('gw.discord.delete.fail', {
			message: 'Delete failed',
			trace: { gatewayId },
			data: { channelId: ui.kind === 'message' ? ui.channelId : undefined, uiId: ui.id },
		});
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

	ws.on('reconnecting', ({ attempt, delayMs }) => {
		log.warn('gw.ws.reconnecting', {
			message: `Reconnecting to CP (attempt ${attempt}, delay ${delayMs}ms)`,
			trace: { gatewayId },
			data: { attempt, delayMs },
		});
	});

	ws.on('reconnected', ({ attempt }) => {
		log.info('gw.ws.reconnected', {
			message: `Reconnected to CP after ${attempt} attempt(s)`,
			trace: { gatewayId },
			data: { attempt },
		});
	});

	log.info('gw.ws.connect_attempt', {
		message: `Connecting to ${cpWsUrl}`,
		trace: { gatewayId },
		data: { url: cpWsUrl },
	});
	await ws.connect();

	bot.once(Events.ClientReady, async () => {
		log.info('gw.ready', {
			message: `Discord ready as ${bot.user?.tag ?? 'unknown'}`,
			trace: { gatewayId },
			data: { discordUserTag: bot.user?.tag },
		});
		botReady = true;
		await maybeSendOnlineMessage();
	});

	bot.on(Events.MessageCreate, async (message) => {
		if (!message.guildId) {
			log.debug('gw.discord.msg.ignored', {
				message: 'Ignored DM message',
				trace: { gatewayId },
				data: { reason: 'dm', authorId: message.author.id },
			});
			return;
		}
		const VIRTU_BOT_ID = process.env.DISCORD_VIRTU_BOT_ID ?? '';
		if (message.author.bot) {
			if (message.author.id === VIRTU_BOT_ID) {
				// Allow virtu test bot through
			} else if (message.author.id === bot.user?.id) {
				return;
			} else {
				return;
			}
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

		const binding = bindings.getBindingFor(convo);
		if (!binding) {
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
		const projectId = binding.projectId;
		const bindingVerbose = binding.verbose !== false;

		log.debug('gw.binding.hit', {
			message: `Bound to project ${projectId}`,
			trace: { gatewayId, projectId },
			data: {
				conversationKey: conversationKey(convo),
				matched: convo.threadId ? 'thread' : 'channel',
				verbose: bindingVerbose,
			},
		});

		const promptPreview =
			message.content.length > 100 ? `${message.content.slice(0, 100)}…` : message.content;
		let ui: UiHandle | undefined;
		try {
			const channel = await bot.channels.fetch(message.channelId);
			if (!channel?.isTextBased() || !('send' in channel)) {
				log.warn('gw.discord.placeholder.unavailable', {
					message: 'Channel not sendable for placeholder',
					trace: { gatewayId, projectId },
					data: { channelId: message.channelId },
				});
			} else {
				const initialMsg = await channel.send(`⏳ **Processing:** ${promptPreview}`);
				ui = {
					gatewayId,
					kind: 'message',
					id: initialMsg.id,
					channelId: initialMsg.channelId,
					threadId: message.channel.isThread() ? message.channelId : undefined,
				};

				log.debug('gw.discord.msg.placeholder_sent', {
					message: 'Placeholder message sent',
					trace: { gatewayId, projectId },
					data: { uiId: initialMsg.id, channelId: initialMsg.channelId, threadId: ui.threadId },
				});
			}
		} catch (error) {
			log.warn('gw.discord.placeholder.failed', {
				message: 'Failed to send placeholder',
				trace: { gatewayId, projectId },
				data: { channelId: message.channelId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		}

		if (ui?.kind === 'message') {
			let pending = pendingMessages.get(projectId);
			if (!pending) {
				pending = [];
				pendingMessages.set(projectId, pending);
			}
			const entry = {
				messageId: ui.id,
				channelId: ui.channelId ?? message.channelId,
				inputContent: message.content,
				verbose: bindingVerbose,
			};
			pending.push(entry);
			// Schedule cleanup so stale placeholders don't linger
			schedulePendingCleanup(projectId, entry);
		}

		sessionEventsManager.sendInput(projectId, message.content, convo, ui);
		log.info('gw.session.input.sent', {
			message: 'Session input sent to control plane',
			trace: { gatewayId, projectId },
			data: {
				messageId: ui?.kind === 'message' ? ui.id : undefined,
				len: message.content.length,
				threadId: convo.threadId,
			},
		});
	});

	const handleButtonInteraction = async (interaction: ButtonInteraction) => {
		if (
			!interaction.customId.startsWith('run:') &&
			!interaction.customId.startsWith('blaster:') &&
			!interaction.customId.startsWith('rex:')
		) {
			return false;
		}
		const parts = interaction.customId.split(':');
		if (parts.length < 4) return false;
		const projectId = parts[1];
		const runId = parts[2];
		const actionId = parts.slice(3).join(':');

		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: interaction.message.id,
			channelId: interaction.channelId,
		};

		log.debug('gw.discord.action.received', {
			message: `Button action: ${actionId}`,
			trace: { gatewayId, projectId, runId, uiId: ui.id },
			data: { customId: interaction.customId, userId: interaction.user.id },
		});

		sessionEventsManager.sendAction(projectId, runId, actionId);
		log.info('gw.session.action.sent', {
			message: `Session action sent: ${actionId}`,
			trace: { gatewayId, projectId, runId },
			data: { actionId },
		});

		return true;
	};

	const onInteraction = async (interaction: ButtonInteraction) => {
		const handled = await handleButtonInteraction(interaction);
		if (!handled) return;

		try {
			await interaction.deferUpdate();
		} catch (error) {
			log.warn('gw.discord.action.defer_fail', {
				message: 'Failed to defer button update',
				trace: { gatewayId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		}
	};

	bot.on(Events.InteractionCreate, async (interaction) => {
		if (!interaction.isButton()) return;
		await onInteraction(interaction as ButtonInteraction);
	});

	log.info('gw.discord.login', {
		message: 'Logging in to Discord',
		trace: { gatewayId },
	});
	await bot.login(botToken);
}

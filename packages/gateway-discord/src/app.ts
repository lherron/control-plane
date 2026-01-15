import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@lherron/gateway-core';
import {
	type BindingsSnapshot,
	BindingsSnapshotSchema,
	type ControlPlaneDelete,
	ControlPlaneDeleteSchema,
	type ControlPlaneSend,
	ControlPlaneSendSchema,
	ControlPlaneSidecarResponseSchema,
	type Envelope,
	type GatewayCapabilities,
	type SidecarResponse,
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
	renderSidecarActionsToCustomIds,
	splitIntoChunks,
} from './render.js';
import { SessionEventsManager } from './session-events-manager.js';

export const log = createLogger({ component: 'gateway-discord' });

export async function startGateway(): Promise<void> {
	const consul = new ConsulClient();
	const masterToken = await optionalConfig(consul, 'discord/master_token', 'DISCORD_MASTER_TOKEN');
	const blasterToken =
		(await optionalConfig(consul, 'discord/blaster_token', 'DISCORD_BLASTER_TOKEN')) ??
		(await optionalConfig(consul, 'discord/token', 'DISCORD_TOKEN'));
	if (!blasterToken) {
		throw new Error(
			'Missing config: blaster token not set (DISCORD_BLASTER_TOKEN or DISCORD_TOKEN)',
		);
	}
	const useDualBot = Boolean(masterToken);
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
	});

	const master = new Client({
		intents: [
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMessages,
			GatewayIntentBits.MessageContent,
		],
	});
	const blaster = useDualBot
		? new Client({
				intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
			})
		: master;

	const bindings = new BindingIndex();
	let sentOnlineMessage = false;
	let bindingsReceived = false;
	let masterReady = false;
	let blasterReady = false;

	const runMessages = new Map<
		string,
		{
			channelId: string;
			messageId: string;
			extraMessageIds: string[];
			lastContent: string[];
		}
	>();
	const runDeferred = new Map<string, { channelId: string; uiId: string; inputContent: string }>();

	const pendingMessages = new Map<
		string,
		Array<{
			messageId: string;
			channelId: string;
			inputContent: string;
			deleteTimer?: NodeJS.Timeout;
		}>
	>();
	const SIDECAR_WAIT_TIMEOUT_MS = 3000;
	const PENDING_PLACEHOLDER_TTL_MS = 3000;
	const sidecarWaits = new Map<
		string,
		{ promise: Promise<void>; resolve: () => void; timeout: NodeJS.Timeout }
	>();
	const ensureSidecarWait = (messageId: string): void => {
		if (sidecarWaits.has(messageId)) return;
		let resolve!: () => void;
		const promise = new Promise<void>((res) => {
			resolve = res;
		});
		const timeout = setTimeout(() => {
			sidecarWaits.delete(messageId);
			resolve();
		}, SIDECAR_WAIT_TIMEOUT_MS);
		sidecarWaits.set(messageId, {
			promise,
			resolve: () => {
				clearTimeout(timeout);
				sidecarWaits.delete(messageId);
				resolve();
			},
			timeout,
		});
	};
	const resolveSidecarWait = (messageId: string): void => {
		const wait = sidecarWaits.get(messageId);
		if (!wait) return;
		wait.resolve();
	};
	const waitForSidecarSend = async (messageId?: string): Promise<void> => {
		if (!messageId) return;
		const wait = sidecarWaits.get(messageId);
		if (wait) await wait.promise;
	};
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

	const clientsForOps = master === blaster ? [master] : [blaster, master];

	const deleteMessageWithAnyClient = async (ui: UiHandle): Promise<boolean> => {
		if (ui.kind !== 'message' || !ui.channelId) return false;
		for (const client of clientsForOps) {
			try {
				const channel = await client.channels.fetch(ui.channelId);
				if (!channel?.isTextBased() || !('messages' in channel)) continue;
				const message = await channel.messages.fetch(ui.id);
				if (!message) continue;
				await message.delete();
				return true;
			} catch {
				// Try the next client
			}
		}
		return false;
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
				await waitForSidecarSend(runMessage?.messageId ?? deferred?.uiId);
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
					try {
						const channel = await blaster.channels.fetch(deferred.channelId);
						if (!channel?.isTextBased() || !('send' in channel)) {
							log.warn('gw.session.render.channel_not_sendable', {
								message: `Channel ${deferred.channelId} not sendable`,
								trace: { gatewayId, projectId, runId },
							});
							return;
						}

						const truncatedInput =
							deferred.inputContent.length > 80
								? `${deferred.inputContent.slice(0, 80)}…`
								: deferred.inputContent;
						const initialMsg = await channel.send(`⚡ **Working:** ${truncatedInput}`);

						existing = {
							channelId: deferred.channelId,
							messageId: initialMsg.id,
							extraMessageIds: [],
							lastContent: [],
						};
						runMessages.set(runId, existing);
						runDeferred.delete(runId);

						log.info('gw.session.render.created_deferred', {
							message: `Created message for deferred run ${runId}`,
							trace: { gatewayId, projectId, runId },
							data: { channelId: deferred.channelId, messageId: initialMsg.id },
						});
					} catch (error) {
						log.error('gw.session.render.create_failed', {
							message: `Failed to create message for deferred run ${runId}`,
							trace: { gatewayId, projectId, runId },
							err: { message: error instanceof Error ? error.message : String(error) },
						});
						return;
					}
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
						const channel = await blaster.channels.fetch(channelId);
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
					const channel = await blaster.channels.fetch(existing.channelId);
					if (!channel?.isTextBased() || !('messages' in channel) || !('send' in channel)) return;

					const message = await channel.messages.fetch(existing.messageId);
					if (!message) return;

					const actions = renderActionsToCustomIds(projectId, runId, frame.actions, {
						prefix: 'blaster',
					});
					const fullContent = renderFrameToDiscordContent(frame, capabilities.maxMessageChars);
					const chunks = splitIntoChunks(fullContent, capabilities.maxMessageChars, renderOptions);

					const imageAttachments = extractImagesFromFrame(frame);
					const mediaRefs = extractMediaRefsFromFrame(frame);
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
		if (sentOnlineMessage || !bindingsReceived || !masterReady) return;
		sentOnlineMessage = true;
		const boundChannelIds = bindings.getBoundChannelIds();
		for (const channelId of boundChannelIds) {
			try {
				const channel = await master.channels.fetch(channelId);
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
			const channel = await master.channels.fetch(targetId);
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

	ws.on('cp.sidecar.response', async (env: Envelope) => {
		const payload = ControlPlaneSidecarResponseSchema.parse(env.payload) as SidecarResponse;
		const { ui, content, actions, projectId } = payload;
		if (ui.kind !== 'message' || !ui.channelId) return;
		ensureSidecarWait(ui.id);

		const pending = pendingMessages.get(projectId);
		const pendingEntry = pending?.find((p) => p.messageId === ui.id);
		if (pendingEntry) {
			schedulePendingCleanup(projectId, pendingEntry);
		}
		const shouldDeletePlaceholder = !pendingEntry;

		try {
			const channel = await master.channels.fetch(ui.channelId);
			if (!channel?.isTextBased() || !('send' in channel)) return;

			const buttonActions = renderSidecarActionsToCustomIds(projectId, actions);
			const components =
				buttonActions.length > 0
					? [
							new ActionRowBuilder<ButtonBuilder>().addComponents(
								buttonActions.map(({ action, customId }) => {
									const style = action.kind === 'deny' ? ButtonStyle.Danger : ButtonStyle.Primary;
									return new ButtonBuilder()
										.setCustomId(customId)
										.setLabel(action.label)
										.setStyle(style);
								}),
							),
						]
					: [];

			let edited = false;
			if ('messages' in channel) {
				try {
					const message = await channel.messages.fetch(ui.id);
					if (message) {
						// biome-ignore lint/suspicious/noExplicitAny: discord.js type incompatibility workaround
						await message.edit({ content, components: components as any });
						edited = true;
					}
				} catch {
					// fall through
				}
			}
			if (!edited) {
				// biome-ignore lint/suspicious/noExplicitAny: discord.js type incompatibility workaround
				await channel.send({ content, components: components as any });
				if (shouldDeletePlaceholder) {
					await deleteMessageWithAnyClient(ui);
				}
			}

			log.info('gw.discord.sidecar.sent', {
				message: 'Sidecar response sent',
				trace: { gatewayId, projectId },
				data: { channelId: ui.channelId, uiId: ui.id, len: content.length },
			});
		} catch (error) {
			log.error('gw.discord.sidecar.fail', {
				message: 'Sidecar response failed',
				trace: { gatewayId, projectId },
				data: { channelId: ui.channelId, uiId: ui.id },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			classifyDiscordError(error, 'send', { channelId: ui.channelId, uiId: ui.id });
		} finally {
			resolveSidecarWait(ui.id);
		}
	});

	ws.on('cp.delete', async (env: Envelope) => {
		const payload = ControlPlaneDeleteSchema.parse(env.payload) as ControlPlaneDelete;
		const { ui } = payload;
		const deleted = await deleteMessageWithAnyClient(ui);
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

	log.info('gw.ws.connect_attempt', {
		message: `Connecting to ${cpWsUrl}`,
		trace: { gatewayId },
		data: { url: cpWsUrl },
	});
	await ws.connect();

	const onMasterReady = async (label: string, userTag?: string) => {
		log.info('gw.ready', {
			message: `${label} ready as ${userTag ?? 'unknown'}`,
			trace: { gatewayId },
			data: { discordUserTag: userTag },
		});
		masterReady = true;
		await maybeSendOnlineMessage();
	};

	const onBlasterReady = (label: string, userTag?: string) => {
		log.info('gw.ready', {
			message: `${label} ready as ${userTag ?? 'unknown'}`,
			trace: { gatewayId },
			data: { discordUserTag: userTag },
		});
		blasterReady = true;
	};

	if (master === blaster) {
		master.once(Events.ClientReady, async () => onMasterReady('Discord'));
	} else {
		master.once(Events.ClientReady, async () => onMasterReady('Master', master.user?.tag));
		blaster.once(Events.ClientReady, async () => onBlasterReady('Blaster', blaster.user?.tag));
	}

	master.on(Events.MessageCreate, async (message) => {
		if (!message.guildId) {
			log.debug('gw.discord.msg.ignored', {
				message: 'Ignored DM message',
				trace: { gatewayId },
				data: { reason: 'dm', authorId: message.author.id },
			});
			return;
		}
		const VIRTU_BOT_ID = '1165644636807778414';
		if (message.author.bot) {
			if (message.author.id === VIRTU_BOT_ID) {
				// Allow virtu test bot through
			} else if (message.author.id === master.user?.id || message.author.id === blaster.user?.id) {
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

		const promptPreview =
			message.content.length > 100 ? `${message.content.slice(0, 100)}…` : message.content;
		let ui: UiHandle | undefined;
		try {
			const channel = await master.channels.fetch(message.channelId);
			if (!channel?.isTextBased() || !('send' in channel)) {
				log.warn('gw.discord.placeholder.unavailable', {
					message: 'Master channel not sendable for placeholder',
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
			ensureSidecarWait(ui.id);
			pending.push({
				messageId: ui.id,
				channelId: ui.channelId ?? message.channelId,
				inputContent: message.content,
			});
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

	const handleMasterInteraction = async (interaction: ButtonInteraction) => {
		if (!interaction.customId.startsWith('master:')) return false;
		const parts = interaction.customId.split(':');
		if (parts.length < 3) return false;
		const projectId = parts[1];
		const actionId = parts.slice(2).join(':');

		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: interaction.message.id,
			channelId: interaction.channelId,
		};

		ws.send('gateway.session.action', {
			projectId,
			actionId,
			source: 'sidecar',
			ui,
			at: Date.now(),
		});

		log.info('gw.sidecar.action.sent', {
			message: `Sidecar action sent: ${actionId}`,
			trace: { gatewayId, projectId },
			data: { actionId },
		});

		return true;
	};

	const handleBlasterInteraction = async (interaction: ButtonInteraction) => {
		if (!interaction.customId.startsWith('blaster:') && !interaction.customId.startsWith('rex:')) {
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
		const handled =
			(await handleMasterInteraction(interaction)) || (await handleBlasterInteraction(interaction));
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

	if (master === blaster) {
		master.on(Events.InteractionCreate, async (interaction) => {
			if (!interaction.isButton()) return;
			await onInteraction(interaction as ButtonInteraction);
		});
	} else {
		master.on(Events.InteractionCreate, async (interaction) => {
			if (!interaction.isButton()) return;
			await onInteraction(interaction as ButtonInteraction);
		});
		blaster.on(Events.InteractionCreate, async (interaction) => {
			if (!interaction.isButton()) return;
			await onInteraction(interaction as ButtonInteraction);
		});
	}

	if (useDualBot) {
		log.info('gw.discord.mode', {
			message: 'Starting dual-bot gateway',
			trace: { gatewayId },
		});
		await Promise.all([master.login(masterToken as string), blaster.login(blasterToken)]);
	} else {
		log.warn('gw.discord.mode.single_bot', {
			message: 'Master token missing; falling back to single-bot mode',
			trace: { gatewayId },
		});
		await master.login(blasterToken);
	}
}

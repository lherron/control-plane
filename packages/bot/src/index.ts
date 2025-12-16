import { config } from '@rex/shared';
import { Client, Events, GatewayIntentBits, Partials, type TextChannel } from 'discord.js';
import express from 'express';
import { downloadAttachments } from './attachments.js';
import { MessageUpdater } from './discord.js';
import { createEventRouter } from './event-handler.js';
import { PendingPermissions } from './pending-permissions.js';
import { MessageQueue } from './queue.js';
import { ChannelRouter } from './router.js';
import { SessionManager } from './sessions.js';
import { StateManager } from './state.js';

export async function startBot(): Promise<void> {
	// Initialize components
	const state = new StateManager();
	await state.initialize();

	const discord = new Client({
		intents: [
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMessages,
			GatewayIntentBits.MessageContent,
			GatewayIntentBits.GuildMessageReactions,
		],
		partials: [Partials.Message, Partials.Reaction],
	});

	const router = new ChannelRouter(state);
	const sessions = new SessionManager();
	const updater = new MessageUpdater(discord, state);
	const queue = new MessageQueue(sessions);
	const pendingPermissions = new PendingPermissions();

	// Discord ready event
	discord.once(Events.ClientReady, async (client) => {
		console.log(`[rex] Discord bot ready as ${client.user.tag}`);

		// Send startup message to Rex channel
		try {
			const rexChannel = (await client.channels.fetch(config.rexChannelId)) as TextChannel;
			if (rexChannel) {
				await rexChannel.send('Coming online!');
				console.log('[rex] Sent startup message to Rex channel');
			}
		} catch (error) {
			console.error('[rex] Failed to send startup message:', error);
		}
	});

	// Handle disconnection and reconnection (e.g., after laptop sleep)
	discord.on(Events.ShardDisconnect, (event, shardId) => {
		console.log(`[rex] Shard ${shardId} disconnected (code: ${event.code}). Will attempt reconnect...`);
	});

	discord.on(Events.ShardReconnecting, (shardId) => {
		console.log(`[rex] Shard ${shardId} reconnecting...`);
	});

	discord.on(Events.ShardResume, (shardId, replayedEvents) => {
		console.log(`[rex] Shard ${shardId} resumed. Replayed ${replayedEvents} events.`);
	});

	discord.on(Events.ShardError, (error, shardId) => {
		console.error(`[rex] Shard ${shardId} error:`, error);
	});

	// Session invalidated - need to re-login
	discord.on(Events.Invalidated, async () => {
		console.log('[rex] Session invalidated. Re-logging in...');
		try {
			await discord.login(config.discordToken);
			console.log('[rex] Re-login successful');
		} catch (error) {
			console.error('[rex] Re-login failed:', error);
		}
	});

	// Handle incoming Discord messages
	discord.on(Events.MessageCreate, async (msg) => {
		// Ignore bot messages
		if (msg.author.bot) return;

		const channelName = msg.channel && 'name' in msg.channel ? msg.channel.name : msg.channelId;
		console.log(`[rex] Received message in #${channelName} (${msg.channelId}) from ${msg.author.username}`);

		// Check if this channel is mapped to a project
		const project = router.getProject(msg.channelId);
		if (!project) {
			console.log(`[rex] No project mapped to channel ${msg.channelId}`);
			return;
		}

		console.log(`[rex] Message in #${channelName} for project ${project.projectId}`);

		// Check if this is a permission response (Y/N/A for always)
		const msgLower = msg.content.trim().toLowerCase();
		if (msgLower === 'y' || msgLower === 'n' || msgLower === 'yes' || msgLower === 'no' || msgLower === 'a' || msgLower === 'always') {
			const msgState = await state.getMessageState(project.projectId);
			if (msgState?.status === 'awaiting_permission' && pendingPermissions.hasPending(project.projectId)) {
				const approve = msgLower === 'y' || msgLower === 'yes' || msgLower === 'a' || msgLower === 'always';
				const alwaysApprove = msgLower === 'a' || msgLower === 'always';

				console.log(
					`[rex] Permission ${approve ? 'approved' : 'denied'}${alwaysApprove ? ' (always)' : ''} via text for ${project.projectId}`,
				);

				// Enable auto-approve if requested
				if (alwaysApprove) {
					state.setAutoApprove(project.projectId, true);
				}

				// Resolve the pending permission request
				pendingPermissions.resolve(project.projectId, {
					behavior: approve ? 'allow' : 'deny',
					message: approve ? undefined : 'User denied permission',
				});

				// Update status
				msgState.status = 'processing';
				await state.setMessageState(project.projectId, msgState);

				// React to confirm we received it
				await msg.react(alwaysApprove ? '🔓' : approve ? '✅' : '❌');
				return;
			}
		}

		// Create placeholder reply
		const reply = await msg.reply('⏳ Processing...');

		// Download any attachments
		const attachmentPaths = await downloadAttachments(msg.attachments);

		// Store message state
		await state.setMessageState(project.projectId, {
			discordMessageId: msg.id,
			channelId: msg.channelId,
			projectId: project.projectId,
			replyMessageId: reply.id,
			status: 'processing',
			toolHistory: [],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		});

		// Transform &command to /command (Discord doesn't allow / as first char)
		let content = msg.content;
		const isSlashCommand = content.startsWith('&');
		if (isSlashCommand) {
			content = '/' + content.slice(1);
		}

		// Enqueue the message for processing
		await queue.enqueue(
			{
				projectId: project.projectId,
				channelId: msg.channelId,
				discordMessageId: msg.id,
				replyMessageId: reply.id,
				content,
				attachmentPaths,
				timestamp: new Date(),
			},
			project,
		);

		// Special case: slash commands like /clear don't produce hook events
		// Mark them as complete immediately
		if (isSlashCommand) {
			await reply.edit(`✅ Sent: \`${content}\``);
		}
	});

	// Handle reactions for permission requests
	// ✅ = approve once, ❌ = deny, 🔓 = always approve (session-only)
	discord.on(Events.MessageReactionAdd, async (reaction, user) => {
		if (user.bot) return;

		// Fetch partial reaction/message if needed
		if (reaction.partial) {
			try {
				await reaction.fetch();
			} catch (error) {
				console.error('[rex] Failed to fetch partial reaction:', error);
				return;
			}
		}

		const messageId = reaction.message.id;
		const emoji = reaction.emoji.name;
		console.log(`[rex] Reaction ${emoji} on message ${messageId}`);

		// Find which project this reaction belongs to
		const projects = state.listProjects();
		for (const project of projects) {
			const msgState = await state.getMessageState(project.projectId);
			console.log(`[rex] Checking project ${project.projectId}: replyId=${msgState?.replyMessageId}, status=${msgState?.status}`);

			if (
				msgState?.replyMessageId === messageId &&
				msgState.status === 'awaiting_permission' &&
				pendingPermissions.hasPending(project.projectId)
			) {
				const approve = emoji === '✅';
				const deny = emoji === '❌';
				const alwaysApprove = emoji === '🔓';

				if (approve || deny || alwaysApprove) {
					const shouldApprove = approve || alwaysApprove;
					console.log(
						`[rex] Permission ${shouldApprove ? 'approved' : 'denied'}${alwaysApprove ? ' (always)' : ''} for ${project.projectId}`,
					);

					// Enable auto-approve if requested
					if (alwaysApprove) {
						state.setAutoApprove(project.projectId, true);
					}

					// Resolve the pending permission request
					pendingPermissions.resolve(project.projectId, {
						behavior: shouldApprove ? 'allow' : 'deny',
						message: shouldApprove ? undefined : 'User denied permission',
					});

					// Update status
					msgState.status = 'processing';
					await state.setMessageState(project.projectId, msgState);

					// Remove our reactions
					try {
						await reaction.message.reactions.removeAll();
					} catch {
						// May not have permission to remove reactions
					}
				}
				break;
			}
		}
	});

	// Start Express HTTP server for hook events
	const app = express();
	app.use(express.json());

	// Mount event handler routes
	app.use('/event', createEventRouter(updater, queue, state, pendingPermissions));

	// Health check endpoint
	app.get('/health', (_req, res) => {
		res.json({ ok: true, timestamp: new Date().toISOString() });
	});

	// List projects endpoint (for debugging)
	app.get('/projects', (_req, res) => {
		res.json({ projects: state.listProjects() });
	});

	// Start HTTP server
	const port = config.botPort;
	app.listen(port, '127.0.0.1', () => {
		console.log(`[rex] Hook receiver listening on http://127.0.0.1:${port}`);
	});

	// Login to Discord
	await discord.login(config.discordToken);
}

// Export components for CLI usage
export { StateManager } from './state.js';
export { SessionManager } from './sessions.js';
export { ChannelRouter } from './router.js';
export { MessageUpdater } from './discord.js';
export { MessageQueue } from './queue.js';

// Start the bot when run directly
startBot().catch((error) => {
	console.error('[rex] Fatal error:', error);
	process.exit(1);
});

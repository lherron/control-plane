import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { type ProjectConfig, config, paths, projectIdFromPath, tmuxSessionName } from '@rex/shared';
import { ChannelType, REST, Routes } from 'discord.js';

interface AddProjectOptions {
	channel?: string;
	name?: string;
}

export async function addProject(projectPath: string, options: AddProjectOptions): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	// Resolve and validate path
	const absPath = resolve(projectPath);
	if (!existsSync(absPath)) {
		console.error(`Error: Path does not exist: ${absPath}`);
		process.exit(1);
	}

	// Derive project ID and name
	const projectId = options.name
		? options.name.toLowerCase().replace(/[^a-z0-9-]/g, '-')
		: projectIdFromPath(absPath);

	const projectName = options.name || basename(absPath);

	console.log(`Adding project: ${projectName} (${projectId})`);
	console.log(`  Path: ${absPath}`);

	// Load or create projects.json
	const projectsPath = paths.projectsJson();
	const stateDir = dirname(projectsPath);

	// Ensure state directory exists
	if (!existsSync(stateDir)) {
		mkdirSync(stateDir, { recursive: true });
	}

	// Also ensure messages directory exists
	const messagesDir = paths.messagesDir();
	if (!existsSync(messagesDir)) {
		mkdirSync(messagesDir, { recursive: true });
	}

	let projects: {
		channels: Record<string, ProjectConfig>;
		projects: Record<string, ProjectConfig>;
	} = {
		channels: {},
		projects: {},
	};

	if (existsSync(projectsPath)) {
		projects = JSON.parse(readFileSync(projectsPath, 'utf-8'));
	}

	// Check if project already exists
	if (projects.projects[projectId]) {
		console.error(`Error: Project ${projectId} already registered`);
		process.exit(1);
	}

	// Get or create Discord channel
	let channelId = options.channel;

	if (!channelId) {
		console.log('Creating Discord channel...');
		channelId = await createDiscordChannel(projectName);
	}

	// Create project config
	const projectConfig: ProjectConfig = {
		projectId,
		channelId,
		projectPath: absPath,
		tmuxSession: tmuxSessionName(projectId),
		createdAt: new Date().toISOString(),
	};

	// Save to projects.json
	projects.channels[channelId] = projectConfig;
	projects.projects[projectId] = projectConfig;
	writeFileSync(projectsPath, JSON.stringify(projects, null, 2));

	// Install hooks in project
	await installHooks(absPath, projectId);

	console.log('\nProject registered successfully!');
	console.log(`  Project ID: ${projectId}`);
	console.log(`  Channel ID: ${channelId}`);
	console.log(`  tmux session: ${projectConfig.tmuxSession}`);
	console.log(`\nHooks installed in ${absPath}/.claude/settings.json`);
}

async function createDiscordChannel(name: string): Promise<string> {
	const rest = new REST({ version: '10' }).setToken(config.discordToken);

	try {
		const channel = (await rest.post(Routes.guildChannels(config.discordGuildId), {
			body: {
				name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
				type: ChannelType.GuildText,
			},
		})) as { id: string };

		console.log(`  Created channel: #${name} (${channel.id})`);
		return channel.id;
	} catch (error) {
		console.error('Failed to create Discord channel:', error);
		process.exit(1);
	}
}

async function installHooks(projectPath: string, projectId: string): Promise<void> {
	const claudeDir = join(projectPath, '.claude');
	const settingsPath = join(claudeDir, 'settings.json');

	// Ensure .claude directory exists
	if (!existsSync(claudeDir)) {
		mkdirSync(claudeDir, { recursive: true });
	}

	// Load existing settings or create new
	let settings: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		try {
			settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
		} catch {
			// Start fresh if malformed
		}
	}

	// Get the path to the hooks CLI
	// In development, use local path; in production, use npx
	const hooksCommand = process.env.REX_HOOKS_PATH
		? `node ${process.env.REX_HOOKS_PATH}`
		: 'npx @lherron/rex-hooks';

	// Create hooks configuration matching Claude Code's expected format
	const hooks = {
		PreToolUse: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} pre-tool-use`,
					},
				],
			},
		],
		PostToolUse: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} post-tool-use`,
					},
				],
			},
		],
		PermissionRequest: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} permission-request`,
					},
				],
			},
		],
		Stop: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} stop`,
					},
				],
			},
		],
		Notification: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} notification`,
					},
				],
			},
		],
	};

	settings.hooks = hooks;

	writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
}

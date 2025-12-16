import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDiscordConfig } from './consul.js';

// Cache discord config to avoid repeated consul calls
let discordConfigCache: { token: string; guildId: string; rexChannelId: string } | null = null;

/**
 * Find the monorepo root by looking for package.json with workspaces
 */
function findMonorepoRoot(): string {
	let dir = process.cwd();
	while (dir !== '/') {
		const pkgPath = join(dir, 'package.json');
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
				if (pkg.workspaces) {
					return dir;
				}
			} catch {
				// Continue searching
			}
		}
		dir = dirname(dir);
	}
	return process.cwd();
}

function getDiscordConfigCached() {
	if (!discordConfigCache) {
		discordConfigCache = getDiscordConfig();
	}
	return discordConfigCache;
}

/**
 * Environment configuration with defaults
 */
export const config = {
	get stateDir(): string {
		return process.env.REX_STATE_DIR || join(findMonorepoRoot(), 'state');
	},

	get botPort(): number {
		return Number.parseInt(process.env.REX_BOT_PORT || '7420', 10);
	},

	get botUrl(): string {
		return process.env.REX_BOT_URL || `http://127.0.0.1:${this.botPort}`;
	},

	get discordToken(): string {
		return getDiscordConfigCached().token;
	},

	get discordGuildId(): string {
		return getDiscordConfigCached().guildId;
	},

	get rexChannelId(): string {
		return getDiscordConfigCached().rexChannelId;
	},
};

/**
 * File paths for state storage
 */
export const paths = {
	projectsJson: () => join(config.stateDir, 'projects.json'),
	messagesDir: () => join(config.stateDir, 'messages'),
	messageState: (projectId: string) => join(paths.messagesDir(), `${projectId}.json`),
	attachmentsDir: () => join(config.stateDir, 'attachments'),
};

/**
 * Generate tmux session name for a project
 */
export function tmuxSessionName(projectId: string): string {
	return `rex-${projectId}`;
}

/**
 * Derive project ID from path (sanitized directory name)
 */
export function projectIdFromPath(projectPath: string): string {
	const basename = projectPath.split('/').pop() || 'unnamed';
	return basename.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

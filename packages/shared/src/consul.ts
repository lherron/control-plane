import { execSync } from 'node:child_process';

const CONSUL_PREFIX = 'cfg/dev/_global';

/**
 * Get a value from Consul KV store.
 * Falls back to environment variable if Consul is unavailable.
 */
export function getConsulValue(key: string, fallbackEnvVar?: string): string | undefined {
	try {
		const result = execSync(`consul kv get ${CONSUL_PREFIX}/${key}`, {
			encoding: 'utf-8',
			stdio: ['pipe', 'pipe', 'pipe'],
		}).trim();
		return result || undefined;
	} catch {
		// Consul unavailable or key not found, try env var fallback
		if (fallbackEnvVar) {
			return process.env[fallbackEnvVar];
		}
		return undefined;
	}
}

/**
 * Get Discord configuration from Consul.
 */
export function getDiscordConfig(): { token: string; guildId: string; rexChannelId: string } {
	const token = getConsulValue('discord/token', 'DISCORD_TOKEN');
	const guildId = getConsulValue('discord/guild_id', 'DISCORD_GUILD_ID');
	const rexChannelId = getConsulValue('discord/rex_channel_id', 'REX_CHANNEL_ID');

	if (!token) throw new Error('Discord token not found in Consul or DISCORD_TOKEN env var');
	if (!guildId) throw new Error('Discord guild ID not found in Consul or DISCORD_GUILD_ID env var');
	if (!rexChannelId)
		throw new Error('Rex channel ID not found in Consul or REX_CHANNEL_ID env var');

	return { token, guildId, rexChannelId };
}

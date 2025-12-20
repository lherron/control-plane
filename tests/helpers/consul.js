import { execSync } from 'node:child_process';

const DEFAULT_PREFIX = 'cfg/dev/_global';

export function getConsulValue(key, opts) {
	const prefix = opts?.prefix ?? process.env.REX_CONSUL_PREFIX ?? DEFAULT_PREFIX;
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

export function getDiscordConfigFromConsul() {
	const token = getConsulValue('discord/token');
	const guildId = getConsulValue('discord/guild_id');
	const rexChannelId = getConsulValue('discord/rex_channel_id');
	return { token, guildId, rexChannelId };
}

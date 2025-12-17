import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { getDiscordConfigFromConsul } from '../helpers/consul.js';

const { token } = getDiscordConfigFromConsul();

test('discord token from consul can login (smoke)', { skip: !token, timeout: 30_000 }, async () => {
	assert.ok(token);

	const client = new Client({ intents: [GatewayIntentBits.Guilds] });
	try {
		const ready = once(client, Events.ClientReady);
		await client.login(token);
		await Promise.race([
			ready,
			delay(25_000).then(() => {
				throw new Error('Timed out waiting for Discord ClientReady');
			}),
		]);
	} finally {
		client.destroy();
	}
});

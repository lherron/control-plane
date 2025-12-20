import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { getDiscordConfigFromConsul } from '../helpers/consul.js';

const { token, rexChannelId } = getDiscordConfigFromConsul();
const shouldSend = process.env.REX_ITEST_SEND_DISCORD_MESSAGE === '1';

test(
	'discord can send an integration-test message to rex channel',
	{ skip: !shouldSend || !token || !rexChannelId, timeout: 30_000 },
	async () => {
		assert.ok(token);
		assert.ok(rexChannelId);

		const client = new Client({ intents: [GatewayIntentBits.Guilds] });
		try {
			const ready = once(client, Events.ClientReady);
			await client.login(token);
			await ready;

			const channel = await client.channels.fetch(rexChannelId);
			assert.ok(channel?.isTextBased(), 'rex channel must be text-based');

			const content = `[rex-itest] hello from rex vNext integration tests (${new Date().toISOString()}) id=${randomUUID()}`;
			// @ts-ignore discord.js narrows isTextBased() but TS doesn't infer send() reliably on union
			const msg = await channel.send({ content });
			assert.ok(msg?.id);
		} finally {
			client.destroy();
		}
	},
);

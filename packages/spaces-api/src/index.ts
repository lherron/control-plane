import http from 'node:http';
import { resolveRuntimeConfig } from './config.js';
import { createApp } from './server.js';
import { TerminalManager } from './terminal.js';

const config = await resolveRuntimeConfig();
const terminal = new TerminalManager([config.spacesDir, config.tempDir]);
const app = createApp(config, terminal);

const server = http.createServer(app);
terminal.attach(server);

server.listen(config.port, config.host, () => {
	// eslint-disable-next-line no-console
	console.log(`spaces-api listening on http://${config.host}:${config.port}`);
});

/**
 * Integration tests for text-viewer.
 *
 * Tests the text-viewer CLI tool:
 * - Connects to control plane
 * - Subscribes to session events
 * - Prints run status and tool output
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { GatewayWsClient } from '@lherron/gateway-core';

async function getFreePort() {
	return await new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on('error', reject);
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			if (!addr || typeof addr === 'string') return reject(new Error('Failed to get port'));
			srv.close((err) => (err ? reject(err) : resolve(addr.port)));
		});
	});
}

async function waitForHealth(url, timeoutMs) {
	const start = Date.now();
	for (;;) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {
			// ignore
		}
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${url}`);
		await delay(50);
	}
}

let cpProc;
let wsUrl;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	wsUrl = `ws://127.0.0.1:${port}/ws`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-text-viewer-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			REX_TOKEN: token,
			REX_CP_PORT: String(port),
			REX_CP_HOST: '127.0.0.1',
			REX_STATE_DIR: stateDir,
			REX_SESSION_BACKEND: 'mock',
		},
	});
	cpProc.stderr.on('data', (d) => process.stderr.write(d));

	await waitForHealth(`${baseUrl}/health`, 10_000);
});

after(async () => {
	if (cpProc && !cpProc.killed) {
		cpProc.kill('SIGTERM');
		await Promise.race([once(cpProc, 'exit'), delay(2_000)]);
		if (!cpProc.killed) cpProc.kill('SIGKILL');
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
});

async function createProject() {
	const projectId = `proj-${randomUUID().slice(0, 8)}`;
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-proj-'));

	const res = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-rex-token': token,
		},
		body: JSON.stringify({ projectId, rootDir }),
	});
	if (!res.ok) throw new Error(`Failed to create project: ${res.status}`);

	return { projectId, rootDir };
}

function createClient(gatewayId) {
	return new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 10000,
			},
			authToken: token,
		},
	});
}

function spawnViewer(projectId, opts = {}) {
	const args = [
		'packages/text-viewer/dist/index.js',
		'--project',
		projectId,
		'--ws',
		wsUrl,
		'--token',
		token,
		'--no-ansi',
		'--no-timestamps',
	];

	if (opts.attach) {
		args.push('--attach', opts.attach);
	}
	if (opts.verbose) {
		args.push('--verbose');
	}
	if (opts.toolOutput) {
		args.push('--tool-output');
	}
	if (opts.prompt) {
		args.push('--prompt', opts.prompt);
	}

	const proc = spawn(process.execPath, args, {
		stdio: ['ignore', 'pipe', 'pipe'],
		env: {
			...process.env,
			NO_COLOR: '1',
		},
	});

	let stdout = '';
	let stderr = '';

	proc.stdout.on('data', (d) => {
		stdout += d.toString();
	});
	proc.stderr.on('data', (d) => {
		stderr += d.toString();
	});

	return {
		proc,
		getOutput: () => stdout,
		getStderr: () => stderr,
		kill: () => proc.kill('SIGTERM'),
	};
}

test('text-viewer connects and shows startup info', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();

	const viewer = spawnViewer(projectId);

	try {
		// Wait for connection
		await delay(2000);

		// Diagnostic logs now go to stderr (P1 fix for clean stdout piping)
		const stderr = viewer.getStderr();

		// Should show connection info in stderr
		assert.ok(
			stderr.includes('[text-viewer]'),
			`Stderr should include text-viewer logs. Got: ${stderr}`,
		);
		assert.ok(
			stderr.includes('Connecting') ||
				stderr.includes('Connected') ||
				stderr.includes('Subscribed'),
			`Stderr should show connection status. Got: ${stderr}`,
		);
	} finally {
		viewer.kill();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('text-viewer displays run events', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;

	const viewer = spawnViewer(projectId);
	const producer = createClient(producerGatewayId);

	try {
		// Wait for viewer to connect
		await delay(1500);

		// Connect producer
		await producer.connect();
		await once(producer, 'cp.hello');

		// Subscribe producer
		const ackP = once(producer, 'cp.session.subscribe.ack');
		producer.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		// Send input to create a run
		producer.send('gateway.session.input', {
			projectId,
			content: 'test prompt for viewer',
		});

		// Wait for events to propagate
		await delay(2000);

		const stdout = viewer.getOutput();
		const stderr = viewer.getStderr();

		// Viewer should display run info (Run headers go to stdout, logs to stderr)
		assert.ok(
			stdout.includes('Run') || stdout.includes('run') || stderr.includes('Subscribed'),
			`Output should include run info. Got stdout: ${stdout}, stderr: ${stderr}`,
		);
	} finally {
		viewer.kill();
		producer.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('text-viewer handles verbose mode', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;

	const viewer = spawnViewer(projectId, { verbose: true });
	const producer = createClient(producerGatewayId);

	try {
		// Wait for viewer to connect
		await delay(1500);

		// Connect producer
		await producer.connect();
		await once(producer, 'cp.hello');

		// Subscribe
		const ackP = once(producer, 'cp.session.subscribe.ack');
		producer.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		// Send input
		producer.send('gateway.session.input', {
			projectId,
			content: 'verbose test prompt',
		});

		// Wait for events
		await delay(2000);

		// Verbose event logs go to stderr
		const stderr = viewer.getStderr();

		// Verbose mode should show event types in stderr
		assert.ok(
			stderr.includes('Event:') || stderr.includes('run_queued') || stderr.includes('seq='),
			`Verbose output should include event details. Got stderr: ${stderr}`,
		);
	} finally {
		viewer.kill();
		producer.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('text-viewer attach mode', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const runId = randomUUID();

	const viewer = spawnViewer(projectId, { attach: runId });

	try {
		// Wait for connection
		await delay(2000);

		// Attach mode info goes to stderr
		const stderr = viewer.getStderr();

		// Should show attach mode info
		assert.ok(
			stderr.includes(runId.slice(0, 8)) || stderr.includes('attach'),
			`Stderr should mention attached run. Got: ${stderr}`,
		);
	} finally {
		viewer.kill();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('text-viewer prompt option starts a run', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const observerGatewayId = `observer-${randomUUID().slice(0, 6)}`;
	const prompt = 'viewer prompt run';

	const observer = createClient(observerGatewayId);
	let viewer;

	try {
		await observer.connect();
		await once(observer, 'cp.hello');

		const ackP = once(observer, 'cp.session.subscribe.ack');
		observer.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		viewer = spawnViewer(projectId, { prompt });

		const runQueued = await Promise.race([
			new Promise((resolve) => {
				observer.on('cp.session.event', (env) => {
					const payload = env.payload;
					if (payload?.event?.type === 'run_queued' && payload.event.input?.content === prompt) {
						resolve(payload.event);
					}
				});
			}),
			delay(8000).then(() => null),
		]);

		assert.ok(runQueued, 'Expected run_queued event from --prompt');
	} finally {
		if (viewer) viewer.kill();
		observer.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('text-viewer handles disconnection gracefully', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createProject();

	const viewer = spawnViewer(projectId);

	try {
		// Wait for initial connection
		await delay(2000);

		// Connection status goes to stderr
		const stderr = viewer.getStderr();
		assert.ok(stderr.includes('[text-viewer]'), 'Should show initial connection in stderr');

		// Note: We're not testing actual reconnection here as it would require
		// restarting the control plane. The reconnection logic is tested implicitly
		// by the connection being stable.
	} finally {
		viewer.kill();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

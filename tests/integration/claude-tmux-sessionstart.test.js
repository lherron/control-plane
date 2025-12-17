import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import * as fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const shouldRun = process.env.REX_ITEST_CLAUDE_SESSIONSTART === '1';

function commandWorks(cmd, args) {
	const res = spawnSync(cmd, args, { stdio: 'ignore' });
	return !res.error && res.status === 0;
}

const hasTmux = commandWorks('tmux', ['-V']);

function parseCommandLine(cmdline) {
	const trimmed = cmdline.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith('[')) {
		try {
			const arr = JSON.parse(trimmed);
			if (Array.isArray(arr) && arr.every((v) => typeof v === 'string')) return arr;
		} catch {
			// ignore
		}
	}

	const out = [];
	let cur = '';
	let quote = null;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
				continue;
			}
			if (ch === '\\' && quote === '"') {
				i++;
				if (i < trimmed.length) cur += trimmed[i];
				continue;
			}
			cur += ch;
			continue;
		}

		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}

		if (ch === '\\') {
			i++;
			if (i < trimmed.length) cur += trimmed[i];
			continue;
		}

		if (ch === ' ' || ch === '\t' || ch === '\n') {
			if (cur) out.push(cur);
			cur = '';
			continue;
		}

		cur += ch;
	}
	if (cur) out.push(cur);
	return out;
}

function resolveClaudePath() {
	const res = spawnSync('which', ['claude'], { encoding: 'utf-8' });
	if (res.status === 0) {
		const p = String(res.stdout).trim().split('\n')[0];
		if (p) return p;
	}
	return undefined;
}

function listNvmNodes() {
	const nvmDir = process.env.NVM_DIR || path.join(os.homedir(), '.nvm');
	const versionsDir = path.join(nvmDir, 'versions', 'node');
	try {
		const entries = fsSync.readdirSync(versionsDir, { withFileTypes: true });
		const nodes = [];
		for (const ent of entries) {
			if (!ent.isDirectory()) continue;
			const nodePath = path.join(versionsDir, ent.name, 'bin', 'node');
			if (fsSync.existsSync(nodePath)) nodes.push(nodePath);
		}
		nodes.sort().reverse();
		return nodes;
	} catch {
		return [];
	}
}

function findWorkingClaudeCmd() {
	const override = process.env.REX_ITEST_CLAUDE_CMD;
	if (override) {
		const parsed = parseCommandLine(override);
		return parsed.length > 0 ? parsed : undefined;
	}

	if (commandWorks('claude', ['--version'])) return ['claude'];

	const claudePath = resolveClaudePath();
	if (!claudePath) return undefined;

	for (const nodePath of listNvmNodes()) {
		if (commandWorks(nodePath, [claudePath, '--version'])) return [nodePath, claudePath];
	}

	return undefined;
}

const claudeCmd = shouldRun ? findWorkingClaudeCmd() : undefined;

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
		await delay(100);
	}
}

async function cpFetchJson(baseUrl, token, pathname, { method = 'GET', body } = {}) {
	const res = await fetch(`${baseUrl}${pathname}`, {
		method,
		headers: {
			'content-type': 'application/json',
			'x-rex-token': token,
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`${method} ${pathname} failed (${res.status}): ${text}`);
	}
	if (res.status === 204) return undefined;
	return await res.json();
}

function isSessionStartHookName(name) {
	return typeof name === 'string' && /session.*start/i.test(name);
}

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectDir;
let tmuxSession;
let projectId;

before(async () => {
	if (!shouldRun || !hasTmux || !claudeCmd) return;

	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-claude-itest-'));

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

	projectId = `claude-${randomUUID().slice(0, 8)}`;
	projectDir = await fs.mkdtemp(path.join(os.tmpdir(), `rex-claude-proj-${projectId}-`));
	tmuxSession = `rex-it-${projectId}`;

	await fs.mkdir(path.join(projectDir, '.claude'), { recursive: true });

	const hookBinPath = path.resolve(process.cwd(), 'packages/hooks-bin/dist/index.js');
	const hooks = {
		hooks: {
			SessionStart: [
				{
					matcher: '',
					hooks: [
						{
							type: 'command',
							command: `REX_TOKEN=${token} REX_CP_URL=${baseUrl} REX_HOOK_EVENT_TIMEOUT_MS=2000 node ${hookBinPath}`,
							timeout: 5,
						},
					],
				},
			],
		},
	};

	await fs.writeFile(
		path.join(projectDir, '.claude', 'settings.json'),
		`${JSON.stringify(hooks, null, 2)}\n`,
		'utf-8',
	);

	await cpFetchJson(baseUrl, token, '/admin/projects', {
		method: 'POST',
		body: { projectId, rootDir: projectDir, tmuxSession },
	});
});

after(async () => {
	if (tmuxSession && hasTmux) {
		spawnSync('tmux', ['kill-session', '-t', tmuxSession], { stdio: 'ignore' });
	}
	if (cpProc && !cpProc.killed) {
		cpProc.kill('SIGTERM');
		await Promise.race([once(cpProc, 'exit'), delay(2_000)]);
		if (!cpProc.killed) cpProc.kill('SIGKILL');
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (projectDir) await fs.rm(projectDir, { recursive: true, force: true });
});

test(
	'tmux+claude emits SessionStart hook observed by control plane',
	{ skip: !shouldRun || !hasTmux || !claudeCmd, timeout: 60_000 },
	async () => {
		assert.ok(projectDir);
		assert.ok(tmuxSession);
		assert.ok(projectId);
		assert.ok(Array.isArray(claudeCmd) && claudeCmd.length > 0);

		const start = spawnSync(
			'tmux',
			['new-session', '-d', '-s', tmuxSession, '-c', projectDir, ...claudeCmd],
			{ stdio: 'ignore' },
		);
		assert.equal(start.status, 0, start.error?.message);

		const deadline = Date.now() + 45_000;
		const startedAt = Date.now();
		let nudged = false;
		let lastLedger = [];
		while (Date.now() < deadline) {
			if (!nudged && Date.now() - startedAt > 10_000) {
				nudged = true;
				spawnSync('tmux', ['send-keys', '-t', tmuxSession, 'Enter'], { stdio: 'ignore' });
			}

			const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=2000');
			lastLedger = ledger;
			const found = ledger.find(
				(e) => e.k === 'hook.event' && e.projectId === projectId && isSessionStartHookName(e.hook),
			);
			if (found) return;

			await delay(250);
		}

		const pane = spawnSync('tmux', ['capture-pane', '-pt', tmuxSession, '-S', '-120'], {
			encoding: 'utf-8',
		});
		const paneText = pane.status === 0 ? String(pane.stdout).trim() : '[tmux capture failed]';

		throw new Error(
			`Did not observe SessionStart hook event for projectId=${projectId}.\n` +
				`tmux pane tail:\n${paneText}\n` +
				`ledger tail (hook.event only):\n${JSON.stringify(
					(lastLedger ?? []).filter((e) => e.k === 'hook.event'),
					null,
					2,
				)}`,
		);
	},
);

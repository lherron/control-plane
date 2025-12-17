import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { TmuxClaudeBackend } from '@rex/session-tmux-claude';

function commandWorks(cmd, args) {
	const res = spawnSync(cmd, args, { stdio: 'ignore' });
	return !res.error && res.status === 0;
}

const hasTmux = commandWorks('tmux', ['-V']);

test(
	'TmuxClaudeBackend can start/send/restart via tmux (no Claude)',
	{ skip: !hasTmux, timeout: 20_000 },
	async () => {
		const projectId = `tmux-${randomUUID().slice(0, 8)}`;
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-tmux-proj-'));
		const tmuxSession = `rex-it-${projectId}`;

		const projects = new Map([
			[
				projectId,
				{
					projectId,
					rootDir,
					tmuxSession,
					createdAt: Date.now(),
				},
			],
		]);

		const backend = new TmuxClaudeBackend((id) => projects.get(id), {
			claudeCmd: ['bash', '-lc', 'cat'],
			claudeBootMs: 100,
		});

		try {
			const project = projects.get(projectId);
			assert.ok(project);
			await backend.ensureStarted(project);

			const status1 = await backend.status(projectId);
			assert.equal(status1.healthy, true);
			assert.equal(status1.tmuxSession, tmuxSession);

			const payload = `hello-${randomUUID().slice(0, 6)}\nworld`;
			await backend.sendUserPrompt(projectId, payload, {
				attachments: [{ kind: 'url', url: 'https://example.com', filename: 'a.txt' }],
			});

			await delay(200);
			const pane = spawnSync('tmux', ['capture-pane', '-pt', tmuxSession, '-S', '-120'], {
				encoding: 'utf-8',
			});
			assert.equal(pane.status, 0);
			const text = String(pane.stdout);
			assert.equal(text.includes('hello-'), true);
			assert.equal(text.includes('world'), true);
			assert.equal(text.includes('Attachments:'), true);
			assert.equal(text.includes('- https://example.com (a.txt)'), true);

			await backend.restart(projectId, 'itest');
			const status2 = await backend.status(projectId);
			assert.equal(status2.healthy, true);
		} finally {
			spawnSync('tmux', ['kill-session', '-t', tmuxSession], { stdio: 'ignore' });
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	SessionBackend,
	SessionStatus,
} from '@rex/shared';

function run(
	command: string,
	args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (buf) => {
			stdout += buf.toString('utf-8');
		});
		child.stderr.on('data', (buf) => {
			stderr += buf.toString('utf-8');
		});
		child.on('error', reject);
		child.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }));
	});
}

export interface TmuxClaudeBackendOptions {
	claudeCmd?: string[];
	claudeBootMs?: number;
}

export class TmuxClaudeBackend implements SessionBackend {
	private readonly claudeCmd: string[];
	private readonly claudeBootMs: number;

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		opts?: TmuxClaudeBackendOptions,
	) {
		this.claudeCmd = opts?.claudeCmd?.length ? opts.claudeCmd : ['claude'];
		this.claudeBootMs = opts?.claudeBootMs ?? 4000;
	}

	async ensureStarted(project: ProjectConfig): Promise<void> {
		const tmuxSession = this.getTmuxSession(project);
		const has = await run('tmux', ['has-session', '-t', tmuxSession]);
		if (has.code === 0) return;

		const created = await run('tmux', [
			'new-session',
			'-d',
			'-s',
			tmuxSession,
			'-c',
			project.rootDir,
			...this.claudeCmd,
		]);
		if (created.code !== 0) {
			throw new Error(
				`tmux new-session failed (${created.code}): ${created.stderr || created.stdout}`,
			);
		}

		await delay(this.claudeBootMs);
	}

	async restart(projectId: ProjectId, reason?: string): Promise<void> {
		const project = this.requireProject(projectId);
		const tmuxSession = this.getTmuxSession(project);
		await run('tmux', ['kill-session', '-t', tmuxSession]);
		await this.ensureStarted(project);
		void reason;
	}

	async status(projectId: ProjectId): Promise<SessionStatus> {
		const project = this.getProject(projectId);
		if (!project) return { projectId, healthy: false, backendKind: 'tmux-claude' };

		const tmuxSession = this.getTmuxSession(project);
		const has = await run('tmux', ['has-session', '-t', tmuxSession]);
		return {
			projectId,
			healthy: has.code === 0,
			backendKind: 'tmux-claude',
			tmuxSession,
			lastSeenAt: Date.now(),
		};
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: { attachments?: AttachmentRef[] },
	): Promise<void> {
		const project = this.requireProject(projectId);
		await this.ensureStarted(project);

		const tmuxSession = this.getTmuxSession(project);
		let content = text;
		if (opts?.attachments?.length) {
			const attachmentLines = opts.attachments.map((a) => {
				if (a.kind === 'url') return `- ${a.url ?? '[url]'}${a.filename ? ` (${a.filename})` : ''}`;
				return `- ${a.filename ?? '[file]'}${a.sha256 ? ` (${a.sha256})` : ''}`;
			});
			content += `\n\nAttachments:\n${attachmentLines.join('\n')}`;
		}

		const lines = content.split('\n');
		if (lines.length > 0) {
			const first = await run('tmux', ['send-keys', '-t', tmuxSession, lines[0]]);
			if (first.code !== 0)
				throw new Error(`tmux send-keys failed: ${first.stderr || first.stdout}`);
		}

		for (let i = 1; i < lines.length; i++) {
			const res = await run('tmux', ['send-keys', '-t', tmuxSession, 'C-j', lines[i]]);
			if (res.code !== 0) throw new Error(`tmux send-keys failed: ${res.stderr || res.stdout}`);
		}

		const enter = await run('tmux', ['send-keys', '-t', tmuxSession, 'Enter']);
		if (enter.code !== 0)
			throw new Error(`tmux send-keys Enter failed: ${enter.stderr || enter.stdout}`);
	}

	private requireProject(projectId: ProjectId): ProjectConfig {
		const project = this.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		return project;
	}

	/**
	 * Get tmux session name from project config.
	 * Supports both legacy tmuxSession field and new sessionBackend config.
	 */
	private getTmuxSession(project: ProjectConfig): string {
		// New sessionBackend config takes precedence
		if (project.sessionBackend?.kind === 'tmux-claude') {
			return project.sessionBackend.tmuxSession;
		}
		// Fall back to legacy tmuxSession field
		if (project.tmuxSession) {
			return project.tmuxSession;
		}
		throw new Error(`No tmux session configured for project ${project.projectId}`);
	}
}

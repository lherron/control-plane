import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProjectConfig } from '@rex/shared';

const execAsync = promisify(exec);

export class SessionManager {
	/**
	 * Ensure a tmux session exists for the project.
	 * Creates one with `claude` running if it doesn't exist.
	 */
	async ensureSession(project: ProjectConfig): Promise<boolean> {
		const { tmuxSession, projectPath } = project;

		try {
			// Check if session exists
			await execAsync(`tmux has-session -t ${tmuxSession} 2>/dev/null`);
			return false; // Already existed
		} catch {
			// Session doesn't exist, create it
			console.log(`[rex] Creating tmux session ${tmuxSession} in ${projectPath}`);

			await execAsync(`tmux new-session -d -s ${tmuxSession} -c "${projectPath}" "claude"`);

			// Give Claude Code time to initialize (welcome screen, etc.)
			await this.delay(4000);
			return true; // Newly created
		}
	}

	/**
	 * Send a message to Claude via tmux send-keys.
	 */
	async sendMessage(project: ProjectConfig, message: string): Promise<void> {
		// Escape single quotes for shell
		const escaped = message.replace(/'/g, "'\\''");

		// For multiline messages, use Ctrl+J between lines, then Enter to submit
		const lines = escaped.split('\n');

		if (lines.length === 1) {
			// Send text first
			await execAsync(`tmux send-keys -t ${project.tmuxSession} '${escaped}'`);
		} else {
			// Send first line
			await execAsync(`tmux send-keys -t ${project.tmuxSession} '${lines[0]}'`);

			// Send remaining lines with Ctrl+J (newline without submit)
			for (let i = 1; i < lines.length; i++) {
				await execAsync(`tmux send-keys -t ${project.tmuxSession} C-j '${lines[i]}'`);
			}
		}

		// Small delay to let Claude process the text
		await this.delay(200);

		// Submit with Enter
		await execAsync(`tmux send-keys -t ${project.tmuxSession} Enter`);
	}

	/**
	 * Check if a session is alive.
	 */
	async isSessionAlive(project: ProjectConfig): Promise<boolean> {
		try {
			await execAsync(`tmux has-session -t ${project.tmuxSession} 2>/dev/null`);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Kill a tmux session.
	 */
	async killSession(project: ProjectConfig): Promise<void> {
		try {
			await execAsync(`tmux kill-session -t ${project.tmuxSession}`);
		} catch {
			// Ignore errors if session doesn't exist
		}
	}

	/**
	 * Capture the current tmux pane content (for debugging).
	 */
	async capturePane(project: ProjectConfig): Promise<string> {
		try {
			const { stdout } = await execAsync(`tmux capture-pane -pt ${project.tmuxSession} -S -50`);
			return stdout;
		} catch {
			return '';
		}
	}

	private delay(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}

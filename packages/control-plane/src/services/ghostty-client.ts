/**
 * Ghostty Terminal API Client
 *
 * Client for interacting with the Ghostty v2 REST API to control terminal windows/tabs.
 * See: https://ghostty.org/docs (API_GUIDE.md)
 */

import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

/** Location for new terminal creation */
export type TerminalLocation = 'window' | 'tab';

/** Request body for creating a new terminal */
export interface CreateTerminalRequest {
	/** Where to create the terminal: "window" (default) or "tab" */
	location?: TerminalLocation;
	/** Initial working directory path */
	working_directory?: string;
	/** Command to execute after shell initialization */
	command?: string;
	/** Environment variables as key-value pairs */
	env?: Record<string, string>;
	/** UUID of parent terminal (for tabs) */
	parent?: string;
}

/** Scope for statusbar changes */
export type StatusBarScope = 'surface' | 'window';

/** Request body for setting terminal statusbar */
export interface StatusBarRequest {
	/** Left-aligned text */
	left?: string;
	/** Center-aligned text */
	center?: string;
	/** Right-aligned text */
	right?: string;
	/** Show/hide the status bar */
	visible?: boolean;
	/** Toggle visibility (takes precedence over visible) */
	toggle?: boolean;
	/** Scope: "surface" (default) or "window" */
	scope?: StatusBarScope;
	/** Foreground (text) color */
	fg?: string;
	/** Background color */
	bg?: string;
}

/** Terminal object returned by Ghostty API */
export interface GhosttyTerminal {
	id: string;
	title: string;
	working_directory?: string;
	kind: 'normal' | 'quick';
	focused: boolean;
	columns: number;
	rows: number;
	cell_width: number;
	cell_height: number;
}

/** Error response from Ghostty API */
export interface GhosttyError {
	error: string;
	message?: string;
}

/** Screen contents response */
export interface GhosttyScreen {
	id: string;
	contents: string;
}

/** Details response for specific terminal info */
export interface GhosttyDetails {
	type: string;
	value: string;
}

export class GhosttyClient {
	private baseUrl: string;

	constructor(
		private host = '127.0.0.1',
		private port = 19999,
	) {
		this.baseUrl = `http://${host}:${port}`;
	}

	/**
	 * Create a new terminal window or tab.
	 */
	async createTerminal(request: CreateTerminalRequest = {}): Promise<GhosttyTerminal> {
		const url = `${this.baseUrl}/api/v2/terminals`;

		log.info('ghostty.create-terminal', {
			message: 'Creating new terminal',
			data: { location: request.location ?? 'window', url },
		});

		const response = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(request),
		});

		if (!response.ok) {
			const errorText = await response.text();
			let errorMessage: string;
			try {
				const errorJson = JSON.parse(errorText) as GhosttyError;
				errorMessage = errorJson.message ?? errorJson.error ?? errorText;
			} catch {
				errorMessage = errorText;
			}

			log.error('ghostty.create-terminal-failed', {
				message: 'Failed to create terminal',
				data: { status: response.status, error: errorMessage },
			});

			throw new Error(`Ghostty API error (${response.status}): ${errorMessage}`);
		}

		const terminal = (await response.json()) as GhosttyTerminal;

		log.info('ghostty.terminal-created', {
			message: 'Terminal created successfully',
			data: { id: terminal.id, title: terminal.title },
		});

		return terminal;
	}

	/**
	 * List all terminals.
	 */
	async listTerminals(): Promise<GhosttyTerminal[]> {
		const url = `${this.baseUrl}/api/v2/terminals`;

		const response = await fetch(url);

		if (!response.ok) {
			const errorText = await response.text();
			throw new Error(`Ghostty API error (${response.status}): ${errorText}`);
		}

		const result = (await response.json()) as { terminals: GhosttyTerminal[] };
		return result.terminals;
	}

	/**
	 * Get the focused terminal.
	 */
	async getFocusedTerminal(): Promise<GhosttyTerminal | null> {
		const url = `${this.baseUrl}/api/v2/terminals/focused`;

		const response = await fetch(url);

		if (response.status === 404) {
			return null;
		}

		if (!response.ok) {
			const errorText = await response.text();
			throw new Error(`Ghostty API error (${response.status}): ${errorText}`);
		}

		return (await response.json()) as GhosttyTerminal;
	}

	/**
	 * Check if the Ghostty API is available.
	 */
	async isAvailable(): Promise<boolean> {
		try {
			const response = await fetch(`${this.baseUrl}/api/v2/`, {
				signal: AbortSignal.timeout(2000),
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	/**
	 * Get full screen contents including scrollback (like tmux capture-pane -p).
	 */
	async getScreen(terminalId: string): Promise<GhosttyScreen> {
		const url = `${this.baseUrl}/api/v2/terminals/${terminalId}/screen`;

		log.info('ghostty.get-screen', {
			message: 'Getting terminal screen contents',
			data: { terminalId },
		});

		const response = await fetch(url);

		if (!response.ok) {
			const errorText = await response.text();
			throw new Error(`Ghostty API error (${response.status}): ${errorText}`);
		}

		return (await response.json()) as GhosttyScreen;
	}

	/**
	 * Get visible screen contents only (without scrollback).
	 */
	async getVisible(terminalId: string): Promise<string> {
		const url = `${this.baseUrl}/api/v2/terminals/${terminalId}/details/visible`;

		const response = await fetch(url);

		if (!response.ok) {
			const errorText = await response.text();
			throw new Error(`Ghostty API error (${response.status}): ${errorText}`);
		}

		const result = (await response.json()) as GhosttyDetails;
		return result.value;
	}

	/**
	 * Get current selection text.
	 */
	async getSelection(terminalId: string): Promise<string | null> {
		const url = `${this.baseUrl}/api/v2/terminals/${terminalId}/details/selection`;

		const response = await fetch(url);

		if (!response.ok) {
			const errorText = await response.text();
			throw new Error(`Ghostty API error (${response.status}): ${errorText}`);
		}

		const result = (await response.json()) as GhosttyDetails;
		return result.value || null;
	}

	/**
	 * Set the programmable status bar for a terminal.
	 */
	async setStatusBar(terminalId: string, request: StatusBarRequest): Promise<void> {
		const url = `${this.baseUrl}/api/v2/terminals/${terminalId}/statusbar`;

		log.info('ghostty.set-statusbar', {
			message: 'Setting terminal statusbar',
			data: { terminalId, ...request },
		});

		const response = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(request),
		});

		if (!response.ok) {
			const errorText = await response.text();
			let errorMessage: string;
			try {
				const errorJson = JSON.parse(errorText) as GhosttyError;
				errorMessage = errorJson.message ?? errorJson.error ?? errorText;
			} catch {
				errorMessage = errorText;
			}

			log.error('ghostty.set-statusbar-failed', {
				message: 'Failed to set statusbar',
				data: { terminalId, status: response.status, error: errorMessage },
			});

			throw new Error(`Ghostty API error (${response.status}): ${errorMessage}`);
		}

		log.info('ghostty.statusbar-set', {
			message: 'Statusbar set successfully',
			data: { terminalId },
		});
	}

	/**
	 * Send raw output data to a terminal (e.g., OSC escape sequences).
	 */
	async sendOutput(terminalId: string, data: string): Promise<void> {
		const url = `${this.baseUrl}/api/v2/terminals/${terminalId}/output`;

		log.info('ghostty.send-output', {
			message: 'Sending terminal output',
			data: { terminalId },
		});

		const response = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ data }),
		});

		if (!response.ok) {
			const errorText = await response.text();
			let errorMessage: string;
			try {
				const errorJson = JSON.parse(errorText) as GhosttyError;
				errorMessage = errorJson.message ?? errorJson.error ?? errorText;
			} catch {
				errorMessage = errorText;
			}

			log.error('ghostty.send-output-failed', {
				message: 'Failed to send terminal output',
				data: { terminalId, status: response.status, error: errorMessage },
			});

			throw new Error(`Ghostty API error (${response.status}): ${errorMessage}`);
		}

		let success = true;
		try {
			const payload = (await response.json()) as { success?: boolean };
			if (payload && payload.success === false) success = false;
		} catch {
			// ignore non-JSON responses
		}

		if (!success) {
			throw new Error('Ghostty output failed');
		}

		log.info('ghostty.output-sent', {
			message: 'Terminal output sent successfully',
			data: { terminalId },
		});
	}
}

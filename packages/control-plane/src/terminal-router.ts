/**
 * Terminal Router
 *
 * HTTP API for terminal control via Ghostty's v2 REST API.
 * Proxies requests to the local Ghostty terminal emulator.
 */

import { createLogger } from '@lherron/shared';
import express from 'express';
import { z } from 'zod';
import {
	GhosttyClient,
	type CreateTerminalRequest,
	type StatusBarRequest,
} from './services/ghostty-client.js';

const log = createLogger({ component: 'control-plane' });

// Request validation schemas
const StatusBarSchema = z.object({
	left: z.string().optional(),
	center: z.string().optional(),
	right: z.string().optional(),
	visible: z.boolean().optional(),
	toggle: z.boolean().optional(),
	scope: z.enum(['surface', 'window']).optional(),
});

const CreateTerminalSchema = z.object({
	location: z.enum(['window', 'tab']).optional(),
	working_directory: z.string().optional(),
	command: z.string().optional(),
	env: z.record(z.string()).optional(),
	parent: z.string().optional(),
	statusbar: StatusBarSchema.optional(),
});

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-cp-token');
	return Boolean(token && token === expected);
}

export interface TerminalRouterDeps {
	authToken: string;
	ghosttyClient: GhosttyClient;
}

export function createTerminalRouter(deps: TerminalRouterDeps): express.Router {
	const router = express.Router();
	const { authToken, ghosttyClient } = deps;

	/**
	 * POST /terminal/new
	 *
	 * Create a new terminal window or tab.
	 *
	 * Request body:
	 * - location: "window" (default) or "tab"
	 * - working_directory: Initial working directory path
	 * - command: Command to execute after shell initialization
	 * - env: Environment variables as key-value pairs
	 * - parent: Parent terminal ID (auto-resolved to focused terminal for tabs if not provided)
	 *
	 * Response: Ghostty terminal object
	 */
	router.post('/new', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const parseResult = CreateTerminalSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return res.status(400).json({
				error: 'Validation error',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}

		const { statusbar, ...terminalData } = parseResult.data;
		const request: CreateTerminalRequest = { ...terminalData };

		// For tabs, auto-resolve parent to focused terminal if not provided
		// If no windows exist (no focused terminal), fall back to creating a window
		if (request.location === 'tab' && !request.parent) {
			try {
				const focused = await ghosttyClient.getFocusedTerminal();
				if (focused) {
					request.parent = focused.id;
				} else {
					// No focused terminal means no windows - create a window instead
					log.info('terminal.tab-fallback-to-window', {
						message: 'No focused terminal found, creating window instead of tab',
					});
					request.location = 'window';
				}
			} catch {
				// Error getting focused terminal - fall back to window
				log.info('terminal.tab-fallback-to-window', {
					message: 'Could not get focused terminal, creating window instead of tab',
				});
				request.location = 'window';
			}
		}

		log.info('terminal.create', {
			message: 'Creating terminal',
			data: { location: request.location ?? 'window', parent: request.parent },
		});

		try {
			const terminal = await ghosttyClient.createTerminal(request);

			// Set statusbar if provided
			if (statusbar && Object.keys(statusbar).length > 0) {
				try {
					await ghosttyClient.setStatusBar(terminal.id, statusbar as StatusBarRequest);
				} catch (statusbarError) {
					// Log but don't fail terminal creation if statusbar fails
					log.warn('terminal.statusbar-failed', {
						message: 'Failed to set statusbar on new terminal',
						data: { terminalId: terminal.id },
						err: {
							message:
								statusbarError instanceof Error
									? statusbarError.message
									: 'Unknown error',
						},
					});
				}
			}

			return res.json(terminal);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to create terminal';

			// Check if it's a connection error (Ghostty not running)
			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				log.warn('terminal.ghostty-unavailable', {
					message: 'Ghostty API not available',
				});
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			log.error('terminal.create-failed', {
				message: 'Failed to create terminal',
				err: { message },
			});
			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/list
	 *
	 * List all terminals.
	 *
	 * Response: Array of Ghostty terminal objects
	 */
	router.get('/list', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		try {
			const terminals = await ghosttyClient.listTerminals();
			return res.json({ terminals });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to list terminals';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/focused
	 *
	 * Get the currently focused terminal.
	 *
	 * Response: Ghostty terminal object or null
	 */
	router.get('/focused', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		try {
			const terminal = await ghosttyClient.getFocusedTerminal();
			if (!terminal) {
				return res.status(404).json({ error: 'No focused terminal' });
			}
			return res.json(terminal);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to get focused terminal';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/status
	 *
	 * Check if the Ghostty API is available.
	 *
	 * Response: { available: boolean }
	 */
	router.get('/status', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const available = await ghosttyClient.isAvailable();
		return res.json({ available });
	});

	/**
	 * GET /terminal/screen/:id
	 *
	 * Capture full screen contents including scrollback (like tmux capture-pane -p).
	 *
	 * Response: { id: string, contents: string }
	 */
	router.get('/screen/:id', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const { id } = req.params;

		try {
			const screen = await ghosttyClient.getScreen(id);
			return res.json(screen);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to capture screen';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/visible/:id
	 *
	 * Capture only the visible screen contents (without scrollback).
	 *
	 * Response: { contents: string }
	 */
	router.get('/visible/:id', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const { id } = req.params;

		try {
			const contents = await ghosttyClient.getVisible(id);
			return res.json({ contents });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to capture visible screen';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/selection/:id
	 *
	 * Get the current text selection from a terminal.
	 *
	 * Response: { selection: string | null }
	 */
	router.get('/selection/:id', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const { id } = req.params;

		try {
			const selection = await ghosttyClient.getSelection(id);
			return res.json({ selection });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to get selection';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * POST /terminal/statusbar/:id
	 *
	 * Set the programmable status bar for a terminal.
	 *
	 * Request body:
	 * - left: Left-aligned text
	 * - center: Center-aligned text
	 * - right: Right-aligned text
	 * - visible: Show/hide the status bar
	 * - toggle: Toggle visibility (takes precedence over visible)
	 * - scope: "surface" (default) or "window"
	 *
	 * Response: { success: true }
	 */
	router.post('/statusbar/:id', async (req, res) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const { id } = req.params;

		const parseResult = StatusBarSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return res.status(400).json({
				error: 'Validation error',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}

		const statusbarRequest = parseResult.data;

		// Require at least one field
		if (Object.keys(statusbarRequest).length === 0) {
			return res.status(400).json({
				error: 'At least one of left, center, right, visible, or toggle is required',
			});
		}

		log.info('terminal.set-statusbar', {
			message: 'Setting terminal statusbar',
			data: { terminalId: id, ...statusbarRequest },
		});

		try {
			await ghosttyClient.setStatusBar(id, statusbarRequest as StatusBarRequest);
			return res.json({ success: true });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to set statusbar';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			log.error('terminal.set-statusbar-failed', {
				message: 'Failed to set statusbar',
				data: { terminalId: id },
				err: { message },
			});
			return res.status(500).json({ error: message });
		}
	});

	return router;
}

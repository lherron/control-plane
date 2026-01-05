/**
 * Delta printer for text-viewer.
 *
 * Append-only output that emits incremental updates, avoiding reprinting
 * entire frames. Supports optional coalescing to reduce output spam.
 */

import { type RenderOptions, type Styles, createStyles, renderMarkdown } from './markdown.js';
import type { RunState, RunStatus, ToolExecution, ViewerState } from './state.js';

// ============================================================================
// Types
// ============================================================================

export interface PrinterOptions {
	/** Show timestamps on output lines */
	timestamps: boolean;
	/** Disable ANSI colors */
	noAnsi: boolean;
	/** Terminal width */
	width: number;
	/** Include verbose event info */
	verbose: boolean;
	/** Include tool output */
	toolOutput: boolean;
	/** Max lines of tool output to show */
	maxToolOutputLines: number;
	/** Coalesce window in ms (0 = disabled) */
	coalesceMs: number;
	/** Stream assistant message updates */
	streamAssistant: boolean;
	/** Only print output when a run ends */
	finalOnly: boolean;
	/** Optional prefix for each output line */
	prefix?: string;
	/** Optional hook before each write */
	onBeforeWrite?: () => void;
	/** Optional hook after each write */
	onAfterWrite?: () => void;
}

const defaultOptions: PrinterOptions = {
	timestamps: true,
	noAnsi: false,
	width: process.stdout.columns || 80,
	verbose: false,
	toolOutput: true,
	maxToolOutputLines: 20,
	coalesceMs: 100,
	streamAssistant: false,
	finalOnly: false,
	prefix: undefined,
};

interface PrinterState {
	/** Last printed run ID */
	lastRunId: string | null;
	/** Last printed run status */
	lastStatus: RunStatus | null;
	/** Set of printed tool IDs (to avoid re-printing) */
	printedTools: Set<string>;
	/** Last printed assistant message length */
	lastAssistantLen: number;
	/** Whether we printed the assistant header */
	printedAssistantHeader: boolean;
	/** Last printed permission request ID */
	lastPermissionId: string | null;
}

// ============================================================================
// Printer Class
// ============================================================================

export class DeltaPrinter {
	private opts: PrinterOptions;
	private styles: Styles;
	private state: PrinterState;
	private coalesceTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingState: ViewerState | null = null;

	constructor(opts: Partial<PrinterOptions> = {}) {
		this.opts = { ...defaultOptions, ...opts };
		this.styles = createStyles(this.opts.noAnsi);
		this.state = {
			lastRunId: null,
			lastStatus: null,
			printedTools: new Set(),
			lastAssistantLen: 0,
			printedAssistantHeader: false,
			lastPermissionId: null,
		};
	}

	/**
	 * Print updates based on new state.
	 * Uses coalescing if configured.
	 */
	update(viewerState: ViewerState): void {
		if (this.opts.coalesceMs > 0) {
			this.pendingState = viewerState;
			if (!this.coalesceTimer) {
				this.coalesceTimer = setTimeout(() => {
					this.coalesceTimer = null;
					if (this.pendingState) {
						this.printDelta(this.pendingState);
						this.pendingState = null;
					}
				}, this.opts.coalesceMs);
			}
		} else {
			this.printDelta(viewerState);
		}
	}

	/**
	 * Flush any pending coalesced output.
	 */
	flush(): void {
		if (this.coalesceTimer) {
			clearTimeout(this.coalesceTimer);
			this.coalesceTimer = null;
		}
		if (this.pendingState) {
			this.printDelta(this.pendingState);
			this.pendingState = null;
		}
	}

	/**
	 * Reset printer state (e.g., on reconnect).
	 */
	reset(): void {
		this.flush();
		this.state = {
			lastRunId: null,
			lastStatus: null,
			printedTools: new Set(),
			lastAssistantLen: 0,
			printedAssistantHeader: false,
			lastPermissionId: null,
		};
	}

	// ============================================================================
	// Internal
	// ============================================================================

	private printDelta(viewerState: ViewerState): void {
		const run = viewerState.focusedRunId
			? (viewerState.runs.get(viewerState.focusedRunId) ?? null)
			: null;

		if (this.opts.finalOnly) {
			this.printFinalOnly(run);
			return;
		}

		if (!run) {
			// No focused run
			if (this.state.lastRunId !== null) {
				this.log('info', 'No active run');
				this.state.lastRunId = null;
			}
			return;
		}

		// Check if run changed
		if (run.runId !== this.state.lastRunId) {
			this.printRunHeader(run);
			this.state.lastRunId = run.runId;
			this.state.lastStatus = run.status;
			this.state.printedTools = new Set();
			this.state.lastAssistantLen = 0;
			this.state.printedAssistantHeader = false;
			this.state.lastPermissionId = null;
		}

		// Check for status change
		if (run.status !== this.state.lastStatus) {
			this.printStatusChange(run);
			this.state.lastStatus = run.status;
		}

		// Print new tool executions
		for (const tool of run.toolExecutions) {
			if (!this.state.printedTools.has(tool.toolUseId)) {
				this.printToolStart(tool);
				this.state.printedTools.add(tool.toolUseId);
			}

			// Print tool completion
			if (tool.status !== 'running' && !this.state.printedTools.has(`${tool.toolUseId}:end`)) {
				this.printToolEnd(tool);
				this.state.printedTools.add(`${tool.toolUseId}:end`);
			}
		}

		// Print permission request
		if (run.permissionRequest) {
			if (run.permissionRequest.requestId !== this.state.lastPermissionId) {
				this.printPermissionRequest(run);
				this.state.lastPermissionId = run.permissionRequest.requestId;
			}
		}

		// Print assistant message
		if (run.assistantMessage) {
			// For final status, print full message with markdown rendering
			if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
				if (run.assistantMessage.length > this.state.lastAssistantLen) {
					if (!this.state.printedAssistantHeader) {
						this.println('');
						this.state.printedAssistantHeader = true;
					}
					// P2: For final output, render full markdown
					this.printAssistantMessage(run.assistantMessage.slice(this.state.lastAssistantLen));
					this.state.lastAssistantLen = run.assistantMessage.length;
				}
			} else if (this.opts.streamAssistant) {
				// P2: Stream mode - print raw text deltas without markdown parsing
				// Markdown rendering on partial deltas is fragile and can produce broken output
				if (run.assistantMessage.length > this.state.lastAssistantLen) {
					if (!this.state.printedAssistantHeader) {
						this.println('');
						this.state.printedAssistantHeader = true;
					}
					const delta = run.assistantMessage.slice(this.state.lastAssistantLen);
					// Stream raw text without newline (allows inline accumulation)
					this.write(delta);
					this.state.lastAssistantLen = run.assistantMessage.length;
				}
			}
		}
	}

	private printFinalOnly(run: RunState | null): void {
		if (!run) {
			if (this.state.lastRunId !== null) {
				this.state.lastRunId = null;
				this.state.lastStatus = null;
			}
			return;
		}

		const runChanged = run.runId !== this.state.lastRunId;
		if (runChanged) {
			this.state.lastRunId = run.runId;
			this.state.lastStatus = null;
			this.state.printedTools = new Set();
			this.state.lastAssistantLen = 0;
			this.state.printedAssistantHeader = false;
			this.state.lastPermissionId = null;
		}

		const isTerminal =
			run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';

		if (!isTerminal) {
			this.state.lastStatus = run.status;
			return;
		}

		if (runChanged || this.state.lastStatus !== run.status) {
			this.printRunHeader(run);
			this.printStatusChange(run);
			this.state.lastStatus = run.status;
		}

		for (const tool of run.toolExecutions) {
			if (tool.status === 'running') continue;
			const endKey = `${tool.toolUseId}:end`;
			if (!this.state.printedTools.has(endKey)) {
				this.printToolEnd(tool);
				this.state.printedTools.add(endKey);
			}
		}

		if (run.assistantMessage) {
			if (run.assistantMessage.length > this.state.lastAssistantLen) {
				if (!this.state.printedAssistantHeader) {
					this.println('');
					this.state.printedAssistantHeader = true;
				}
				this.printAssistantMessage(run.assistantMessage.slice(this.state.lastAssistantLen));
				this.state.lastAssistantLen = run.assistantMessage.length;
			}
		}
	}

	private printRunHeader(run: RunState): void {
		const icon = this.getStatusIcon(run.status);
		const inputLines = run.inputContent.split(/\r?\n/);
		const previewLines = inputLines.slice(0, 10);
		const hasMoreLines = inputLines.length > previewLines.length;

		this.println('');
		this.println(this.styles.dim('='.repeat(Math.min(this.opts.width, 80))));
		this.log('run', `${icon} Run ${this.styles.dim(run.runId.slice(0, 8))}`);
		this.log('run', `   ${this.styles.dim('project:')} ${run.projectId}`);
		this.log('run', `   ${this.styles.dim('input:')}`);
		if (previewLines.length === 0) {
			this.log('run', '     (empty)');
		} else {
			for (const line of previewLines) {
				this.log('run', `     ${line}`);
			}
			if (hasMoreLines) {
				this.log('run', '     …');
			}
		}
		this.println(this.styles.dim('-'.repeat(Math.min(this.opts.width, 80))));
	}

	private printStatusChange(run: RunState): void {
		const icon = this.getStatusIcon(run.status);
		const statusText = run.status.replace('_', ' ');

		switch (run.status) {
			case 'queued':
				this.log('status', `${icon} Queued`);
				break;
			case 'running':
				this.log('status', `${icon} Running`);
				break;
			case 'awaiting_permission':
				this.log('status', `${icon} Awaiting permission`);
				break;
			case 'completed':
				this.log('status', `${icon} Completed`);
				break;
			case 'failed':
				this.log('status', `${icon} Failed: ${run.error?.message ?? 'Unknown error'}`);
				break;
			case 'cancelled':
				this.log('status', `${icon} Cancelled${run.cancelReason ? `: ${run.cancelReason}` : ''}`);
				break;
			default:
				this.log('status', `${icon} ${statusText}`);
		}
	}

	private printToolStart(tool: ToolExecution): void {
		const summary = this.formatToolSummary(tool);
		this.log('tool', `${this.styles.toolRunning()} ${this.styles.bold(tool.toolName)} ${summary}`);
	}

	private printToolEnd(tool: ToolExecution): void {
		const icon =
			tool.status === 'completed' ? this.styles.toolCompleted() : this.styles.toolFailed();
		const duration = tool.durationMs ? ` ${this.styles.dim(`(${tool.durationMs}ms)`)}` : '';

		this.log('tool', `${icon} ${tool.toolName}${duration}`);

		// Print tool output if enabled
		if (this.opts.toolOutput && tool.output) {
			this.printToolOutput(tool.output);
		}

		// Print media refs if present
		if (tool.mediaRefs && tool.mediaRefs.length > 0) {
			for (const media of tool.mediaRefs) {
				const label = media.filename ?? media.mimeType ?? 'media';
				this.println(
					`  ${this.styles.dim('|')} ${this.styles.dim('[Media:')} ${label}${this.styles.dim(']')}`,
				);
			}
		}
	}

	private printToolOutput(output: string): void {
		const lines = output.split('\n');
		const maxLines = this.opts.maxToolOutputLines;
		const displayLines = lines.slice(0, maxLines);
		const truncated = lines.length > maxLines;

		for (const line of displayLines) {
			this.println(`  ${this.styles.dim('|')} ${line}`);
		}

		if (truncated) {
			this.println(
				`  ${this.styles.dim('|')} ${this.styles.dim(`... +${lines.length - maxLines} more lines`)}`,
			);
		}
	}

	private printPermissionRequest(run: RunState): void {
		if (!run.permissionRequest) return;

		const { toolName, toolInput } = run.permissionRequest;
		const summary = this.formatToolInput(toolName, toolInput);

		this.log(
			'perm',
			`${this.styles.toolPending()} Permission required: ${this.styles.bold(toolName)}`,
		);
		this.log('perm', `  ${this.styles.dim('input:')} ${summary}`);
		this.log('perm', `  ${this.styles.dim('(awaiting decision from another gateway)')}`);
	}

	private printAssistantMessage(text: string): void {
		const rendered = renderMarkdown(text, {
			width: this.opts.width,
			noAnsi: this.opts.noAnsi,
		});
		this.println(rendered);
	}

	private formatToolSummary(tool: ToolExecution): string {
		return this.formatToolInput(tool.toolName, tool.input);
	}

	private formatToolInput(toolName: string, input: Record<string, unknown>): string {
		const previewChars = 500;
		const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

		switch (toolName) {
			case 'Bash':
				if (typeof input.command === 'string') {
					return this.styles.code(truncate(input.command, previewChars));
				}
				break;
			case 'Read':
				if (typeof input.file_path === 'string') {
					return `read ${this.styles.code(truncate(input.file_path, previewChars))}`;
				}
				break;
			case 'Write':
				if (typeof input.file_path === 'string') {
					return `write ${this.styles.code(truncate(input.file_path, previewChars))}`;
				}
				break;
			case 'Edit':
				if (typeof input.file_path === 'string') {
					return `edit ${this.styles.code(truncate(input.file_path, previewChars))}`;
				}
				break;
			case 'Glob':
				if (typeof input.pattern === 'string') {
					return `glob ${this.styles.code(truncate(input.pattern, previewChars))}`;
				}
				break;
			case 'Grep':
				if (typeof input.pattern === 'string') {
					return `grep ${this.styles.code(truncate(input.pattern, previewChars))}`;
				}
				break;
		}

		// Generic fallback
		const keys = Object.keys(input).slice(0, 2);
		if (keys.length === 0) return '';
		const preview = keys.map((k) => `${k}=${truncate(String(input[k]), previewChars)}`).join(', ');
		return this.styles.dim(`(${preview})`);
	}

	private getStatusIcon(status: RunStatus): string {
		switch (status) {
			case 'queued':
				return this.styles.statusQueued();
			case 'running':
				return this.styles.statusRunning();
			case 'awaiting_permission':
				return this.styles.statusPermission();
			case 'completed':
				return this.styles.statusCompleted();
			case 'failed':
				return this.styles.statusFailed();
			case 'cancelled':
				return this.styles.statusCancelled();
			default:
				return '   ';
		}
	}

	private log(category: string, message: string): void {
		const prefixParts: string[] = [];
		if (this.opts.timestamps) prefixParts.push(this.timestamp());
		if (this.opts.prefix) prefixParts.push(this.opts.prefix);
		const prefix = prefixParts.length > 0 ? `${prefixParts.join(' ')} ` : '';
		const catPrefix = this.opts.verbose ? `[${category}] ` : '';
		this.println(`${prefix}${catPrefix}${message}`);
	}

	private println(line: string): void {
		this.write(`${line}\n`);
	}

	private write(text: string): void {
		this.opts.onBeforeWrite?.();
		process.stdout.write(text);
		this.opts.onAfterWrite?.();
	}

	private timestamp(): string {
		const now = new Date();
		const h = now.getHours().toString().padStart(2, '0');
		const m = now.getMinutes().toString().padStart(2, '0');
		const s = now.getSeconds().toString().padStart(2, '0');
		return this.styles.dim(`${h}:${m}:${s}`);
	}
}

// ============================================================================
// Factory
// ============================================================================

export function createPrinter(opts: Partial<PrinterOptions> = {}): DeltaPrinter {
	return new DeltaPrinter(opts);
}

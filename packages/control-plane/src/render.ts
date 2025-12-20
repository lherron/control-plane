/**
 * @deprecated Legacy render frame builders for cp.render protocol.
 *
 * These functions build RenderFrame objects for the legacy cp.render WS protocol.
 * Gateways are transitioning to the new session events protocol (cp.session.event)
 * which uses event-sourced state instead of pre-rendered frames.
 *
 * This module should be removed once all gateways have fully migrated to the
 * new protocol and no longer depend on cp.render messages.
 *
 * TODO: Remove this module and related cp.render code paths after migration.
 */
import type { RenderAction, RenderFrame, Run } from '@rex/shared';

function truncatePrompt(content: string, maxLen = 100): string {
	return content.length > maxLen ? `${content.slice(0, maxLen)}…` : content;
}

export function renderQueued(run: Run): RenderFrame {
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'queued',
		title: `⏳ ${truncatePrompt(run.input.content)}`,
		blocks: [],
		statusLine: 'queued',
		updatedAt: Date.now(),
	};
}

export function renderProgress(run: Run, statusLine?: string): RenderFrame {
	const blocks: RenderFrame['blocks'] = [];

	// Add tool history with outputs
	if (run.toolHistory && run.toolHistory.length > 0) {
		for (const entry of run.toolHistory) {
			blocks.push({
				t: 'tool',
				toolName: entry.toolName,
				summary: entry.summary,
				output: entry.output,
				approved: entry.approved,
				approvalSource: entry.approvalSource,
			});
		}
	}

	// Only show progress message if no tool history (tool blocks already show status)
	if (blocks.length === 0 && run.progress?.lastMessage) {
		blocks.push({ t: 'markdown' as const, md: run.progress.lastMessage });
	}

	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'progress',
		title: `⚙️ ${truncatePrompt(run.input.content)}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: '…' }],
		statusLine: statusLine ?? run.status,
		updatedAt: Date.now(),
	};
}

export function renderFinal(run: Run, output: string): RenderFrame {
	const blocks: RenderFrame['blocks'] = [];

	// Add tool history with outputs using the tool block type
	if (run.toolHistory && run.toolHistory.length > 0) {
		for (const entry of run.toolHistory) {
			blocks.push({
				t: 'tool',
				toolName: entry.toolName,
				summary: entry.summary,
				output: entry.output,
				approved: entry.approved,
				approvalSource: entry.approvalSource,
			});
		}
	}

	// Add the final output
	blocks.push({ t: 'markdown', md: output });

	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'final',
		title: `✅ ${truncatePrompt(run.input.content)}`,
		blocks,
		statusLine: 'completed',
		updatedAt: Date.now(),
	};
}

export function renderError(run: Run, message: string): RenderFrame {
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'error',
		title: `❌ ${truncatePrompt(run.input.content)}`,
		blocks: [{ t: 'markdown', md: message }],
		statusLine: 'failed',
		updatedAt: Date.now(),
	};
}

export function renderPermission(
	run: Run,
	tool: { name?: string; toolUseId?: string; input?: Record<string, unknown> },
	actions: RenderAction[],
): RenderFrame {
	const blocks: RenderFrame['blocks'] = [];

	// Show tool name prominently
	if (tool.name) {
		blocks.push({ t: 'markdown', md: `**Claude needs your permission to use ${tool.name}**` });
	}

	// Show tool input (e.g., bash command)
	if (tool.input) {
		if (tool.name === 'Bash' && typeof tool.input.command === 'string') {
			blocks.push({ t: 'code', lang: 'bash', code: tool.input.command });
		} else if (tool.name === 'Write' && typeof tool.input.file_path === 'string') {
			blocks.push({ t: 'markdown', md: `File: \`${tool.input.file_path}\`` });
		} else if (tool.name === 'Edit' && typeof tool.input.file_path === 'string') {
			blocks.push({ t: 'markdown', md: `File: \`${tool.input.file_path}\`` });
		} else {
			// Generic: show input as code block
			blocks.push({ t: 'code', lang: 'json', code: JSON.stringify(tool.input, null, 2) });
		}
	}

	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'permission',
		title: `🔐 ${truncatePrompt(run.input.content)}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: 'Permission required' }],
		actions,
		statusLine: 'awaiting permission',
		updatedAt: Date.now(),
	};
}

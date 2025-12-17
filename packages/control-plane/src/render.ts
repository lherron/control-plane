import type { RenderAction, RenderFrame, Run } from '@rex/shared';

export function renderQueued(run: Run): RenderFrame {
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'queued',
		title: `Queued: ${run.projectId}`,
		blocks: [{ t: 'markdown', md: run.input.content }],
		statusLine: 'queued',
		updatedAt: Date.now(),
	};
}

export function renderProgress(run: Run, statusLine?: string): RenderFrame {
	const blocks = [];
	if (run.progress?.lastMessage)
		blocks.push({ t: 'markdown' as const, md: run.progress.lastMessage });
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'progress',
		title: `Running: ${run.projectId}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: '…' }],
		statusLine: statusLine ?? run.status,
		updatedAt: Date.now(),
	};
}

export function renderFinal(run: Run, output: string): RenderFrame {
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'final',
		title: `Done: ${run.projectId}`,
		// Output from Claude is markdown (may contain code blocks), not raw code
		blocks: [{ t: 'markdown', md: output }],
		statusLine: 'completed',
		updatedAt: Date.now(),
	};
}

export function renderError(run: Run, message: string): RenderFrame {
	return {
		runId: run.runId,
		projectId: run.projectId,
		phase: 'error',
		title: `Error: ${run.projectId}`,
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
		title: `Running: ${run.projectId}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: 'Permission required' }],
		actions,
		statusLine: 'awaiting permission',
		updatedAt: Date.now(),
	};
}

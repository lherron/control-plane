#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';

type Json = Record<string, unknown>;

const textDecoder = new TextDecoder();

function getArgValue(args: string[], name: string, fallback?: string): string | undefined {
	const idx = args.indexOf(name);
	if (idx === -1) return fallback;
	return args[idx + 1] ?? fallback;
}

function hasFlag(args: string[], name: string): boolean {
	return args.includes(name);
}

function ensureString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

async function httpJson(
	method: string,
	url: string,
	token: string,
	body?: Json,
	extraHeaders?: Record<string, string>,
): Promise<Json> {
	const headers: Record<string, string> = { 'X-CP-Token': token, ...(extraHeaders ?? {}) };
	let payload: string | undefined;
	if (body) {
		headers['Content-Type'] = 'application/json';
		payload = JSON.stringify(body);
	}
	const res = await fetch(url, {
		method,
		headers,
		body: payload,
	});
	if (!res.ok) {
		const text = textDecoder.decode(await res.arrayBuffer());
		throw new Error(`HTTP ${res.status} for ${method} ${url}: ${text}`);
	}
	const text = textDecoder.decode(await res.arrayBuffer());
	if (!text) return {};
	return JSON.parse(text) as Json;
}

function mapRunStatus(status?: string): string | null {
	if (!status) return null;
	if (['queued', 'running', 'completed', 'failed', 'cancelled', 'timed_out'].includes(status)) {
		return status;
	}
	if (status === 'injecting' || status === 'awaiting_permission') {
		return 'running';
	}
	return null;
}

async function patchTask(
	baseUrl: string,
	token: string,
	workspace: string,
	taskId: string,
	etag: number | undefined,
	fields: Json,
): Promise<Json | null> {
	if (!etag) return null;
	const attempt = async (currentEtag: number): Promise<Json | null> => {
		const resp = await httpJson(
			'PATCH',
			`${baseUrl}/admin/tasks/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}`,
			token,
			fields,
			{ 'If-Match': String(currentEtag) },
		);
		return (resp.task as Json | undefined) ?? null;
	};

	try {
		return await attempt(etag);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (!message.includes('HTTP 409')) {
			throw err;
		}
		const latest = await httpJson(
			'GET',
			`${baseUrl}/admin/tasks/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}`,
			token,
		);
		const latestTask = (latest.task as Json | undefined) ?? null;
		const latestEtag = typeof latestTask?.etag === 'number' ? latestTask.etag : undefined;
		if (latestEtag && latestEtag !== etag) {
			return await attempt(latestEtag);
		}
		throw err;
	}
}

function buildPrompt(task: Json): string {
	const description = (ensureString(task.description) ?? '').trim() || '(no description)';
	return [
		`Task ${task.id}: Run /triage-shaping on:`,
		'',
		`Title: ${task.title}`,
		`Path: ${task.path}`,
		`State: ${task.state}`,
		`Priority: ${task.priority}`,
		'',
		'Description:',
		description,
		'',
	].join('\n');
}

function formatRunResult(detail: Json): string {
	const status = ensureString(detail.status) ?? 'unknown';
	const runId = ensureString(detail.runId) ?? ensureString(detail.id) ?? 'unknown';
	const header = `Async triage result (${runId}, status: ${status})`;

	const response = (detail.response as Json | undefined) ?? {};
	const content = ensureString(response.content);
	if (content) return `${header}\n\n${content}`;

	if (detail.error) {
		const errorText =
			typeof detail.error === 'string' ? detail.error : JSON.stringify(detail.error, null, 2);
		return `${header}\n\nError:\n${errorText}`;
	}

	const toolHistory = Array.isArray(detail.toolHistory) ? detail.toolHistory : [];
	const last = toolHistory.length > 0 ? (toolHistory[toolHistory.length - 1] as Json) : undefined;
	const output = last ? ensureString(last.output) : undefined;
	if (output) return `${header}\n\nTool output:\n${output}`;

	return `${header}\n\nNo response captured.`;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const taskId = args[0];
	if (!taskId) {
		console.error(
			'Usage: webwrkq_async_triage.ts <TASK_ID> [--workspace webwrkq] [--host 127.0.0.1] [--port 18420] [--token dev] [--timeout 120]',
		);
		process.exit(1);
	}

	const workspace = getArgValue(args, '--workspace', 'webwrkq') ?? 'webwrkq';
	const host = getArgValue(args, '--host', '127.0.0.1') ?? '127.0.0.1';
	const port = getArgValue(args, '--port', '18420') ?? '18420';
	const token = getArgValue(args, '--token', process.env.CP_TOKEN ?? 'dev') ?? 'dev';
	const timeout = Number.parseInt(getArgValue(args, '--timeout', '120') ?? '120', 10);
	const skipSessionComment = hasFlag(args, '--no-post-session-comment');

	const baseUrl = `http://${host}:${port}`;
	const taskResp = await httpJson(
		'GET',
		`${baseUrl}/admin/tasks/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}`,
		token,
	);
	const task = (taskResp.task as Json | undefined) ?? null;
	if (!task) {
		throw new Error('Task response missing task payload');
	}
	let etag = typeof task.etag === 'number' ? task.etag : undefined;

	const prompt = buildPrompt(task);
	const runPayload: Json = {
		projectId: workspace,
		prompt,
		maxTurns: 30,
		session: { policy: 'new', backendKind: 'agent-sdk-session' },
		metadata: {
			origin: 'webwrkq-triage',
			taskId: ensureString(task.id),
			taskSlug: ensureString(task.path),
			taskTitle: ensureString(task.title),
		},
		mode: 'detached',
	};
	const runResp = await httpJson('POST', `${baseUrl}/admin/runs`, token, runPayload);
	const runId =
		ensureString(runResp.runId) ??
		(runResp.run && typeof runResp.run === 'object'
			? ensureString((runResp.run as Json).runId)
			: undefined) ??
		ensureString(runResp.id);
	const sessionId =
		ensureString(runResp.sessionId) ??
		(runResp.run && typeof runResp.run === 'object'
			? ensureString((runResp.run as Json).sessionId)
			: undefined);
	if (!runId) {
		throw new Error(`Run creation failed: ${JSON.stringify(runResp)}`);
	}

	const initialStatus = mapRunStatus(ensureString(runResp.status) ?? 'queued') ?? 'queued';
	const updatedTask = await patchTask(baseUrl, token, workspace, taskId, etag, {
		cp_project_id: workspace,
		cp_run_id: runId,
		cp_session_id: sessionId ?? null,
		run_status: initialStatus,
	});
	if (updatedTask && typeof updatedTask.etag === 'number') {
		etag = updatedTask.etag;
	}

	if (!skipSessionComment && sessionId) {
		await httpJson(
			'POST',
			`${baseUrl}/admin/tasks/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}/comments`,
			token,
			{ body: `cpSessionId: ${sessionId}` },
		);
	}

	const start = Date.now();
	let detail: Json = {};
	let intervalMs = 1000;
	while (true) {
		detail = await httpJson('GET', `${baseUrl}/admin/runs/${encodeURIComponent(runId)}`, token);
		const status = ensureString(detail.status) ?? '';
		if (status !== 'queued' && status !== 'running') break;
		if (Date.now() - start > timeout * 1000) break;
		await sleep(intervalMs);
		intervalMs = Math.min(Math.floor(intervalMs * 1.5), 5000);
	}

	const comment = formatRunResult(detail);
	await httpJson(
		'POST',
		`${baseUrl}/admin/tasks/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(taskId)}/comments`,
		token,
		{ body: comment },
	);

	const finalStatus = mapRunStatus(ensureString(detail.status));
	if (finalStatus) {
		const fields: Json = { run_status: finalStatus };
		const sdkSessionId = ensureString(detail.sdkSessionId);
		if (sdkSessionId) {
			fields.sdk_session_id = sdkSessionId;
		}
		const finalTask = await patchTask(baseUrl, token, workspace, taskId, etag, fields);
		if (finalTask && typeof finalTask.etag === 'number') {
			etag = finalTask.etag;
		}
	}

	console.log(`Posted async triage comment for run ${runId}`);
}

main().catch((err) => {
	console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
});

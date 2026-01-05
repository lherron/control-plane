#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';

type Json = Record<string, unknown>;

const textDecoder = new TextDecoder();

function getArgValue(args: string[], name: string, fallback?: string): string | undefined {
	const idx = args.indexOf(name);
	if (idx === -1) return fallback;
	return args[idx + 1] ?? fallback;
}

function ensureString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

type ModelConfig = {
	label: string;
	model: string;
	provider: string;
	origin: string;
};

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

function formatRunResult(detail: Json, label: string): string {
	const status = ensureString(detail.status) ?? 'unknown';
	const runId = ensureString(detail.runId) ?? ensureString(detail.id) ?? 'unknown';
	const header = `${label} skills test result (${runId}, status: ${status})`;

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

	const wantsGemini = args.includes('--gemini');
	const wantsCodex = args.includes('--codex');
	if (wantsGemini && wantsCodex) {
		throw new Error('Choose only one of --gemini or --codex.');
	}

	const configs: Record<string, ModelConfig> = {
		gemini: {
			label: 'Gemini',
			model: 'gemini-3-pro-high',
			provider: 'google-antigravity',
			origin: 'skills-test-gemini',
		},
		codex: {
			label: 'Codex',
			model: 'gpt-5.2-codex-high',
			provider: 'openai-codex',
			origin: 'skills-test-codex',
		},
	};
	const selectedKey = wantsCodex ? 'codex' : 'gemini';
	const config = configs[selectedKey];

	const workspace = getArgValue(args, '--workspace', 'webwrkq') ?? 'webwrkq';
	const host = getArgValue(args, '--host', '127.0.0.1') ?? '127.0.0.1';
	const port = getArgValue(args, '--port', '18420') ?? '18420';
	const token = getArgValue(args, '--token', process.env.CP_TOKEN ?? 'dev') ?? 'dev';
	const timeout = Number.parseInt(getArgValue(args, '--timeout', '120') ?? '120', 10);

	const baseUrl = `http://${host}:${port}`;

	const prompt = 'What skills are available to you? List them all.';
	const runPayload: Json = {
		projectId: workspace,
		prompt,
		maxTurns: 10,
		session: {
			policy: 'new',
			backendKind: 'pi',
			backend: {
				config: {
					model: config.model,
					provider: config.provider,
				},
			},
		},
		metadata: {
			origin: config.origin,
		},
		mode: 'detached',
	};

	console.log(`Starting ${config.label} skills test run...`);
	console.log(`  Project: ${workspace}`);
	console.log(`  Model: ${config.model}`);
	console.log(`  Provider: ${config.provider}`);
	console.log(`  Prompt: "${prompt}"`);
	console.log('');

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

	console.log(`Run started: ${runId}`);
	if (sessionId) {
		console.log(`Session: ${sessionId}`);
	}
	console.log('');

	const start = Date.now();
	let detail: Json = {};
	let intervalMs = 1000;
	while (true) {
		detail = await httpJson('GET', `${baseUrl}/admin/runs/${encodeURIComponent(runId)}`, token);
		const status = ensureString(detail.status) ?? '';
		const normalized = mapRunStatus(status) ?? status;
		process.stdout.write(`\rStatus: ${status}...`);
		if (normalized !== 'queued' && normalized !== 'running') break;
		if (Date.now() - start > timeout * 1000) break;
		await sleep(intervalMs);
		intervalMs = Math.min(Math.floor(intervalMs * 1.5), 5000);
	}
	console.log('\n');

	const result = formatRunResult(detail, config.label);
	console.log(result);
}

main().catch((err) => {
	console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
	process.exit(1);
});

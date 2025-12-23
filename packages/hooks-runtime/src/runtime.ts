import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import {
	HookIngressBodySchema,
	HookPermissionResponseSchema,
	HookStdinBaseSchema,
} from '@lherron/protocol';
import type { HookIngressBody, HookPermissionResponse } from '@lherron/shared';

export function readStdinJson(): unknown {
	const stdin = readFileSync(0, 'utf-8');
	return JSON.parse(stdin);
}

export function validateHookStdin(input: unknown): Record<string, unknown> {
	return HookStdinBaseSchema.parse(input) as Record<string, unknown>;
}

export function makeIngressBody(hook: unknown): HookIngressBody {
	const body: HookIngressBody = {
		hook,
		meta: {
			hookRunId: randomUUID(),
			pid: process.pid,
			ts: Date.now(),
			host: os.hostname(),
		},
	};
	HookIngressBodySchema.parse(body);
	return body;
}

async function fetchJson(
	url: string,
	opts: { token?: string; timeoutMs: number; body: unknown },
): Promise<{ ok: boolean; status: number; json?: unknown }> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), opts.timeoutMs);
	try {
		const res = await fetch(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				...(opts.token ? { 'x-rex-token': opts.token } : {}),
			},
			body: JSON.stringify(opts.body),
			signal: controller.signal,
		});

		if (res.status === 204) return { ok: res.ok, status: res.status };
		const text = await res.text();
		const json = text ? (JSON.parse(text) as unknown) : undefined;
		return { ok: res.ok, status: res.status, json };
	} finally {
		clearTimeout(timeout);
	}
}

export async function postEventBestEffort(
	cpUrl: string,
	token: string | undefined,
	hook: unknown,
	opts?: { timeoutMs?: number; retries?: number; debug?: boolean },
): Promise<void> {
	const timeoutMs = opts?.timeoutMs ?? 1000;
	const retries = opts?.retries ?? 1;
	const body = makeIngressBody(hook);

	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			await fetchJson(`${cpUrl.replace(/\/$/, '')}/hooks/event`, { token, timeoutMs, body });
			return;
		} catch (error) {
			if (opts?.debug) console.error('[rex-hook] /hooks/event failed:', error);
		}
	}
}

export async function requestPermissionDecision(
	cpUrl: string,
	token: string | undefined,
	hook: unknown,
	opts?: { timeoutMs?: number },
): Promise<HookPermissionResponse> {
	const timeoutMs = opts?.timeoutMs ?? 10 * 60 * 1000;
	const body = makeIngressBody(hook);
	const res = await fetchJson(`${cpUrl.replace(/\/$/, '')}/hooks/permission`, {
		token,
		timeoutMs,
		body,
	});
	if (!res.ok) throw new Error(`Permission request failed with status ${res.status}`);
	return HookPermissionResponseSchema.parse(res.json) as HookPermissionResponse;
}

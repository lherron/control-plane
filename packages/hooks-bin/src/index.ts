#!/usr/bin/env node
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
	postEventBestEffort,
	readStdinJson,
	requestPermissionDecision,
	validateHookStdin,
} from '@rex/hooks-runtime';
import type { HookPermissionResponse } from '@rex/shared';

function getCpUrl(): string {
	return process.env.REX_CP_URL || 'http://127.0.0.1:7420';
}

function getToken(): string | undefined {
	return process.env.REX_TOKEN;
}

function getLogPath(): string | undefined {
	const logDir = process.env.REX_LOG_DIR || process.env.REX_HOOK_LOG_DIR;
	if (!logDir) return undefined;
	const expanded = logDir.replace(/^~/, homedir());
	return join(expanded, 'hooks.log');
}

function log(logPath: string | undefined, entry: Record<string, unknown>): void {
	if (!logPath) return;
	try {
		mkdirSync(join(logPath, '..'), { recursive: true });
		appendFileSync(logPath, JSON.stringify({ ts: Date.now(), ...entry }) + '\n');
	} catch {
		// Best effort - don't fail the hook
	}
}

function asDecisionControlJson(resp: HookPermissionResponse): unknown {
	const decision: Record<string, unknown> = {
		behavior: resp.decision,
	};
	if (resp.updatedInput) decision.updatedInput = resp.updatedInput;
	if (resp.message) decision.message = resp.message;

	return {
		hookSpecificOutput: {
			hookEventName: 'PermissionRequest',
			decision,
		},
	};
}

async function main(): Promise<void> {
	const debug = process.env.REX_HOOK_DEBUG === '1';
	const cpUrl = getCpUrl();
	const token = getToken();
	const logPath = getLogPath();

	const raw = readStdinJson();
	const hook = validateHookStdin(raw);
	const hookEventName = String(hook.hook_event_name);

	// Extract common fields for logging
	const logBase = {
		event: hookEventName,
		tool: hook.tool_name,
		toolUseId: hook.tool_use_id,
		sessionId: hook.session_id,
		cwd: hook.cwd,
	};

	if (hookEventName === 'PermissionRequest') {
		log(logPath, { ...logBase, phase: 'request', toolInput: hook.tool_input });
		try {
			const decision = await requestPermissionDecision(cpUrl, token, raw, {
				timeoutMs:
					Number.parseInt(process.env.REX_HOOK_PERMISSION_TIMEOUT_MS || '', 10) || 10 * 60 * 1000,
			});
			log(logPath, { ...logBase, phase: 'decision', decision: decision.decision });
			console.log(JSON.stringify(asDecisionControlJson(decision)));
			process.exit(0);
		} catch (error) {
			if (debug) console.error('[rex-hook] PermissionRequest failed, denying:', error);
			log(logPath, {
				...logBase,
				phase: 'error',
				error: error instanceof Error ? error.message : 'unknown',
			});
			const deny: HookPermissionResponse = {
				decision: 'deny',
				message: 'Rex control plane unavailable or timed out',
				interrupt: true,
			};
			console.log(JSON.stringify(asDecisionControlJson(deny)));
			process.exit(0);
		}
	}

	// Log non-permission hooks
	log(logPath, { ...logBase, toolInput: hook.tool_input, toolResponse: hook.tool_response });

	await postEventBestEffort(cpUrl, token, raw, {
		timeoutMs: Number.parseInt(process.env.REX_HOOK_EVENT_TIMEOUT_MS || '', 10) || 1000,
		retries: Number.parseInt(process.env.REX_HOOK_EVENT_RETRIES || '', 10) || 1,
		debug,
	});

	process.exit(0);
}

main().catch((error) => {
	console.error('[rex-hook] fatal:', error);
	process.exit(1);
});

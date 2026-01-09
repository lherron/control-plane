#!/usr/bin/env node
import {
	postEventBestEffort,
	readStdinJson,
	requestPermissionDecision,
	validateHookStdin,
} from '@lherron/hooks-runtime';
import type { HookPermissionResponse } from '@lherron/shared';
import { FileSink, type Logger, NoopSink, createLogger } from '@lherron/shared';

function getCpUrl(): string {
	return process.env.CP_URL || 'http://127.0.0.1:18420';
}

function getToken(): string | undefined {
	return process.env.CP_TOKEN;
}

function getCpRunId(): string | undefined {
	return process.env.CP_RUN_ID || undefined;
}

function getCpTerminalId(): string | undefined {
	return process.env.CP_TERMINAL_ID || undefined;
}

/**
 * Augment hook payload with CP context from environment variables.
 * Only adds fields if the corresponding env var is set (avoids null/undefined).
 */
function augmentHookWithContext(hook: Record<string, unknown>): Record<string, unknown> {
	const cpRunId = getCpRunId();
	const cpTerminalId = getCpTerminalId();

	const augmented = { ...hook };
	if (cpRunId) augmented.cp_run_id = cpRunId;
	if (cpTerminalId) augmented.cp_terminal_id = cpTerminalId;

	return augmented;
}

function createHookLogger(): Logger {
	const logDir = process.env.CP_LOG_DIR || process.env.CP_HOOK_LOG_DIR;

	// For hooks-bin, we MUST NOT write to stdout since that's reserved for
	// the decision-control JSON. Use file sink if logDir is set, otherwise no-op.
	const sinks = logDir ? [new FileSink({ component: 'hooks-bin', logDir })] : [new NoopSink()];

	return createLogger({ component: 'hooks-bin', sinks });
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
	const debug = process.env.CP_HOOK_DEBUG === '1';
	const cpUrl = getCpUrl();
	const token = getToken();
	const log = createHookLogger();

	const raw = readStdinJson();
	const hook = validateHookStdin(raw);
	const hookEventName = String(hook.hook_event_name);

	// Augment hook with CP context from environment
	const augmentedHook = augmentHookWithContext(hook);
	const cpRunId = getCpRunId();
	const cpTerminalId = getCpTerminalId();

	// Create trace context for correlation
	const trace = {
		sessionId: typeof hook.session_id === 'string' ? hook.session_id : undefined,
		toolUseId: typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined,
		hookEventName,
		cpRunId,
		cpTerminalId,
	};

	if (hookEventName === 'PermissionRequest') {
		log.info('hook.permission.request', {
			message: `Permission request: ${hook.tool_name}`,
			trace,
			data: { toolName: hook.tool_name, cwd: hook.cwd, toolInput: hook.tool_input },
		});

		try {
			const decision = await requestPermissionDecision(cpUrl, token, augmentedHook, {
				timeoutMs:
					Number.parseInt(process.env.CP_HOOK_PERMISSION_TIMEOUT_MS || '', 10) || 10 * 60 * 1000,
			});

			log.info('hook.permission.decision', {
				message: `Permission decision: ${decision.decision}`,
				trace,
				data: { decision: decision.decision, toolName: hook.tool_name },
			});

			console.log(JSON.stringify(asDecisionControlJson(decision)));
			process.exit(0);
		} catch (error) {
			// Passthrough: exit 0 with no output to let Claude Code show normal permission prompt
			if (debug) console.error('[rex-hook] PermissionRequest failed, passing through:', error);

			log.error('hook.permission.error', {
				message: 'Permission request failed, passing through to user',
				trace,
				data: { toolName: hook.tool_name },
				err: { message: error instanceof Error ? error.message : 'unknown' },
			});

			// No JSON output = passthrough to normal permission prompt
			process.exit(0);
		}
	}

	// Log non-permission hooks
	log.info('hook.event', {
		message: `Hook event: ${hookEventName} ${hook.tool_name ?? ''}`.trim(),
		trace,
		data: {
			toolName: hook.tool_name,
			cwd: hook.cwd,
			toolInput: hook.tool_input,
			toolResponse: hook.tool_response,
		},
	});

	await postEventBestEffort(cpUrl, token, augmentedHook, {
		timeoutMs: Number.parseInt(process.env.CP_HOOK_EVENT_TIMEOUT_MS || '', 10) || 1000,
		retries: Number.parseInt(process.env.CP_HOOK_EVENT_RETRIES || '', 10) || 1,
		debug,
	});

	process.exit(0);
}

const startupLog = createHookLogger();
main().catch((error) => {
	startupLog.error('hook.fatal', {
		message: 'Fatal hook error, passing through',
		err: {
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		},
	});
	// Passthrough on fatal error: exit 0 with no output
	process.exit(0);
});

import { spawn } from 'node:child_process';
import { glob } from 'node:fs/promises';
import net from 'node:net';

// Test files to skip from 'bun run test'
const SKIP_TESTS = ['tests/integration/run-wait.test.js'];

const shouldSkipForSqlite = async () => {
	try {
		await import('better-sqlite3');
		return false;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const errObj = err && typeof err === 'object' ? err : undefined;
		const code =
			errObj && 'code' in errObj && typeof errObj.code === 'string' ? errObj.code : undefined;
		const isBindingError =
			code === 'ERR_DLOPEN_FAILED' ||
			message.includes('better_sqlite3.node') ||
			message.includes('Could not locate the bindings file');

		if (isBindingError) {
			console.warn('[tests] Skipping integration tests: better-sqlite3 failed to load.');
			console.warn('[tests] Rebuild native bindings outside the sandbox (bun install --force).');
			console.warn(`[tests] ${message}`);
			return true;
		}

		console.error('[tests] Failed to load better-sqlite3:', err);
		process.exit(1);
	}
};

const hosts = ['127.0.0.1', '0.0.0.0', '::1'];

const listenOnce = (host) =>
	new Promise((resolve) => {
		const srv = net.createServer();
		const onError = (err) => resolve({ ok: false, error: err });
		srv.once('error', onError);
		srv.listen(0, host, () => {
			srv.removeListener('error', onError);
			srv.close(() => resolve({ ok: true }));
		});
	});

const failures = [];
let canListen = false;

if (await shouldSkipForSqlite()) {
	process.exit(0);
}

for (const host of hosts) {
	const result = await listenOnce(host);
	if (result.ok) {
		canListen = true;
		break;
	}
	if (result.error) failures.push(result.error);
}

if (!canListen) {
	const nonSandboxError = failures.find(
		(err) => err?.code && err.code !== 'EPERM' && err.code !== 'EACCES',
	);
	if (nonSandboxError) {
		console.error('[tests] Failed to probe TCP listen capability:', nonSandboxError);
		process.exit(1);
	}
	console.warn('[tests] Skipping integration tests: TCP listen blocked in sandbox.');
	process.exit(0);
}

// Collect test files, excluding those in SKIP_TESTS
const skipSet = new Set(SKIP_TESTS);
const testFiles = [];
for await (const file of glob('tests/integration/*.test.js')) {
	if (!skipSet.has(file)) {
		testFiles.push(file);
	}
}

// Prepare environment: always remove deprecated ASP_HOME (use CP_SPACES_HOME instead)
const testEnv = { ...process.env };
testEnv.ASP_HOME = undefined;

const child = spawn(process.execPath, ['--test', ...testFiles], {
	stdio: 'inherit',
	env: testEnv,
});

child.on('exit', (code) => {
	process.exit(code ?? 1);
});

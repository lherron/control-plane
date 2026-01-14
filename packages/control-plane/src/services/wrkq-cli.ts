import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

export interface WrkqCliOptions {
	wrkqBin: string;
	wrkqadmBin: string;
	cwd?: string;
}

export interface WrkqCommandOptions {
	dbPath?: string;
	actor?: string;
	stdin?: string;
	env?: NodeJS.ProcessEnv;
	cwd?: string;
}

export class WrkqCliError extends Error {
	constructor(
		message: string,
		public readonly command: string,
		public readonly code: number | null,
		public readonly stdout: string,
		public readonly stderr: string,
	) {
		super(message);
		this.name = 'WrkqCliError';
	}
}

type ExecResult = { stdout: string; stderr: string };

export type WrkqCliMetrics = {
	totalCalls: number;
	totalErrors: number;
	errorsByCommand: Record<string, number>;
	lastErrorAt?: string;
	lastError?: {
		command: string;
		code: number | null;
		stderr: string;
	};
};

export class WrkqCli {
	private metrics = {
		totalCalls: 0,
		totalErrors: 0,
		errorsByCommand: new Map<string, number>(),
		lastErrorAt: undefined as string | undefined,
		lastError: undefined as WrkqCliMetrics['lastError'],
	};

	constructor(private readonly options: WrkqCliOptions) {}

	async runJson(args: string[], opts: WrkqCommandOptions = {}): Promise<unknown> {
		const stdout = await this.exec(this.options.wrkqBin, [...args, '--json'], opts);
		const trimmed = stdout.trim();
		if (!trimmed) return null;
		return JSON.parse(trimmed);
	}

	async runNdjson(args: string[], opts: WrkqCommandOptions = {}): Promise<unknown[]> {
		const stdout = await this.exec(this.options.wrkqBin, [...args, '--ndjson'], opts);
		const lines = stdout
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
		return lines.map((line) => JSON.parse(line));
	}

	async runText(args: string[], opts: WrkqCommandOptions = {}): Promise<string> {
		return this.exec(this.options.wrkqBin, args, opts);
	}

	async runAdmJson(args: string[], opts: WrkqCommandOptions = {}): Promise<unknown> {
		const stdout = await this.exec(this.options.wrkqadmBin, [...args, '--json'], opts);
		const trimmed = stdout.trim();
		if (!trimmed) return null;
		return JSON.parse(trimmed);
	}

	async runAdmNdjson(args: string[], opts: WrkqCommandOptions = {}): Promise<unknown[]> {
		const stdout = await this.exec(this.options.wrkqadmBin, [...args, '--ndjson'], opts);
		const lines = stdout
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
		return lines.map((line) => JSON.parse(line));
	}

	async runAdmText(args: string[], opts: WrkqCommandOptions = {}): Promise<string> {
		return this.exec(this.options.wrkqadmBin, args, opts);
	}

	spawnWrkq(args: string[], opts: WrkqCommandOptions = {}): ChildProcessWithoutNullStreams {
		const finalArgs = this.withGlobalFlags(args, opts);
		return spawn(this.options.wrkqBin, finalArgs, {
			stdio: 'pipe',
			env: this.buildEnv(opts),
			cwd: opts.cwd ?? this.options.cwd,
		});
	}

	private async exec(bin: string, args: string[], opts: WrkqCommandOptions): Promise<string> {
		const finalArgs = this.withGlobalFlags(args, opts);
		const commandKey = `${bin} ${finalArgs[0] ?? ''}`.trim();
		this.metrics.totalCalls += 1;
		try {
			const { stdout } = await this.spawnProcess(bin, finalArgs, opts);
			return stdout;
		} catch (err) {
			this.metrics.totalErrors += 1;
			this.metrics.errorsByCommand.set(
				commandKey,
				(this.metrics.errorsByCommand.get(commandKey) ?? 0) + 1,
			);
			if (err instanceof WrkqCliError) {
				this.metrics.lastErrorAt = new Date().toISOString();
				this.metrics.lastError = {
					command: err.command,
					code: err.code,
					stderr: err.stderr.trim(),
				};
			}
			throw err;
		}
	}

	private withGlobalFlags(args: string[], opts: WrkqCommandOptions): string[] {
		const finalArgs = [...args];
		if (opts.dbPath) {
			finalArgs.push('--db', opts.dbPath);
		}
		if (opts.actor) {
			finalArgs.push('--as', opts.actor);
		}
		return finalArgs;
	}

	private buildEnv(opts: WrkqCommandOptions): NodeJS.ProcessEnv {
		const env = { ...process.env, ...(opts.env ?? {}) };
		if (!Object.prototype.hasOwnProperty.call(opts.env ?? {}, 'WRKQ_PROJECT_ROOT')) {
			env.WRKQ_PROJECT_ROOT = '';
		}
		if (opts.dbPath) {
			env.WRKQ_DB_PATH = opts.dbPath;
		}
		if (opts.actor) {
			env.WRKQ_ACTOR = opts.actor;
		}
		return env;
	}

	private spawnProcess(bin: string, args: string[], opts: WrkqCommandOptions): Promise<ExecResult> {
		return new Promise((resolve, reject) => {
			const child = spawn(bin, args, {
				stdio: 'pipe',
				env: this.buildEnv(opts),
				cwd: opts.cwd ?? this.options.cwd,
			});
			let stdout = '';
			let stderr = '';

			child.stdout.setEncoding('utf8');
			child.stderr.setEncoding('utf8');

			child.stdout.on('data', (chunk) => {
				stdout += chunk;
			});
			child.stderr.on('data', (chunk) => {
				stderr += chunk;
			});

			child.on('error', (err) => {
				reject(new WrkqCliError(err.message, [bin, ...args].join(' '), null, stdout, stderr));
			});

			child.on('close', (code, signal) => {
				if (code !== 0 || signal) {
					const detail = signal ? `signal ${signal}` : `code ${code}`;
					reject(
						new WrkqCliError(
							`wrkq command failed with ${detail}`,
							[bin, ...args].join(' '),
							code,
							stdout,
							stderr,
						),
					);
					return;
				}
				resolve({ stdout, stderr });
			});

			if (opts.stdin) {
				child.stdin.write(opts.stdin);
			}
			child.stdin.end();
		});
	}

	getMetrics(): WrkqCliMetrics {
		return {
			totalCalls: this.metrics.totalCalls,
			totalErrors: this.metrics.totalErrors,
			errorsByCommand: Object.fromEntries(this.metrics.errorsByCommand.entries()),
			lastErrorAt: this.metrics.lastErrorAt,
			lastError: this.metrics.lastError,
		};
	}
}

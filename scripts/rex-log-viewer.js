#!/usr/bin/env node
import { basename, dirname } from 'node:path';
import readline from 'node:readline';

const LEVEL_RANK = { debug: 10, info: 20, warn: 30, error: 40 };

function parseArgs(argv) {
	const out = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a) continue;
		if (a === '--help' || a === '-h') out.help = true;
		else if (a === '--no-color') out.color = 'never';
		else if (a === '--color') out.color = argv[++i] ?? 'auto';
		else if (a.startsWith('--component=')) out.component = a.slice('--component='.length);
		else if (a === '--component') out.component = argv[++i] ?? '';
		else if (a.startsWith('--project=')) out.project = a.slice('--project='.length);
		else if (a === '--project') out.project = argv[++i] ?? '';
		else if (a.startsWith('--space=')) out.space = a.slice('--space='.length);
		else if (a === '--space') out.space = argv[++i] ?? '';
		else if (a.startsWith('--run=')) out.run = a.slice('--run='.length);
		else if (a === '--run') out.run = argv[++i] ?? '';
		else if (a.startsWith('--event=')) out.event = a.slice('--event='.length);
		else if (a === '--event') out.event = argv[++i] ?? '';
		else if (a.startsWith('--level=')) out.level = a.slice('--level='.length);
		else if (a === '--level') out.level = argv[++i] ?? '';
		else if (a === '--raw') out.raw = true;
	}
	return out;
}

function usage() {
	return [
		'Usage: tail -F <files> | node scripts/rex-log-viewer.js [options]',
		'',
		'Options:',
		'  --component <name>    Filter by component (substring match)',
		'  --project <projectId> Filter by trace.projectId',
		'  --run <runId>         Filter by trace.runId',
		'  --event <substr>      Filter by event (substring match)',
		'  --level <lvl>         Min level: debug|info|warn|error',
		'  --raw                 Print raw JSON (still filtered)',
		'  --no-color            Disable ANSI color',
		'',
		'Env vars (alternative to flags):',
		'  CP_WATCH_COMPONENT / CP_WATCH_PROJECT / CP_WATCH_RUN / CP_WATCH_EVENT / CP_WATCH_LEVEL',
	].join('\n');
}

function rank(level) {
	return LEVEL_RANK[level] ?? LEVEL_RANK.info;
}

function minLevelFrom(input) {
	if (!input) return 0;
	const lvl = String(input).toLowerCase();
	return rank(lvl);
}

function fmtTime(ts) {
	if (typeof ts !== 'number' || !Number.isFinite(ts)) return '--:--:--.---';
	const d = new Date(ts);
	const pad2 = (n) => String(n).padStart(2, '0');
	const pad3 = (n) => String(n).padStart(3, '0');
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

function shouldColor(args) {
	if (args.color === 'never') return false;
	if (process.env.NO_COLOR) return false;
	if (!process.stdout.isTTY) return false;
	return true;
}

function colorFns(enabled) {
	if (!enabled) {
		const ident = (s) => String(s);
		return {
			reset: ident,
			dim: ident,
			bold: ident,
			red: ident,
			green: ident,
			yellow: ident,
			cyan: ident,
			magenta: ident,
			gray: ident,
		};
	}

	const wrap = (code) => (s) => `\u001b[${code}m${String(s)}\u001b[0m`;
	return {
		reset: (s) => `\u001b[0m${String(s)}`,
		dim: wrap('2'),
		bold: wrap('1'),
		red: wrap('31'),
		green: wrap('32'),
		yellow: wrap('33'),
		cyan: wrap('36'),
		magenta: wrap('35'),
		gray: wrap('90'),
	};
}

function inferComponentFromFile(filePath) {
	if (!filePath) return undefined;
	const base = basename(filePath);
	if (base === 'cp.log') return 'control-plane';
	if (base === 'gateway.log') return 'gateway-discord';
	if (base === 'hooks.log') return 'hooks-bin';
	if (base.endsWith('.jsonl')) {
		const dir = basename(dirname(filePath));
		// ~/.rex/logs/control-plane/DATE.jsonl
		if (dir && dir !== base) return dir;
	}
	return base.replace(/\.(log|jsonl)$/, '') || undefined;
}

function inferLevel(obj) {
	if (!obj || typeof obj !== 'object') return 'info';
	const level = typeof obj.level === 'string' ? obj.level.toLowerCase() : '';
	if (level && LEVEL_RANK[level]) return level;

	// legacy hooks-bin format
	if (typeof obj.phase === 'string' && obj.phase === 'error') return 'error';

	const msg = typeof obj.message === 'string' ? obj.message.toLowerCase() : '';
	if (msg.includes('fatal')) return 'error';
	if (msg.includes('error')) return 'error';
	if (msg.includes('warn')) return 'warn';
	return 'info';
}

function normalize(input, currentFile) {
	if (!input || typeof input !== 'object') return null;
	const obj = input;

	// Legacy hooks-bin JSONL format (packages/hooks-bin)
	if (
		typeof obj.event === 'string' &&
		typeof obj.ts === 'number' &&
		typeof obj.tool === 'string' &&
		(typeof obj.sessionId === 'string' ||
			typeof obj.toolUseId === 'string' ||
			typeof obj.cwd === 'string' ||
			typeof obj.phase === 'string')
	) {
		const hookEventName = obj.event;
		const phase = typeof obj.phase === 'string' ? obj.phase : undefined;
		const event = phase ? `hook.${hookEventName}.${phase}` : `hook.${hookEventName}`;
		return {
			ts: obj.ts,
			level: phase === 'error' ? 'error' : 'info',
			component: inferComponentFromFile(currentFile) ?? 'hooks-bin',
			event,
			message: undefined,
			trace: {
				sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : undefined,
				toolUseId: typeof obj.toolUseId === 'string' ? obj.toolUseId : undefined,
				hookEventName,
			},
			data: {
				tool: obj.tool,
				cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined,
			},
			err: undefined,
			raw: obj,
		};
	}

	// Preferred LogEvent shape
	if (
		typeof obj.event === 'string' &&
		typeof obj.ts === 'number' &&
		(typeof obj.component === 'string' ||
			typeof obj.level === 'string' ||
			typeof obj.message === 'string' ||
			(obj.trace && typeof obj.trace === 'object') ||
			(obj.data && typeof obj.data === 'object') ||
			(obj.err && typeof obj.err === 'object'))
	) {
		const level = inferLevel(obj);
		const component =
			typeof obj.component === 'string'
				? obj.component
				: (inferComponentFromFile(currentFile) ?? 'unknown');

		const trace = obj.trace && typeof obj.trace === 'object' ? obj.trace : {};

		return {
			ts: obj.ts,
			level,
			component,
			event: obj.event,
			message: typeof obj.message === 'string' ? obj.message : undefined,
			trace,
			data: obj.data && typeof obj.data === 'object' ? obj.data : undefined,
			err: obj.err && typeof obj.err === 'object' ? obj.err : undefined,
			raw: obj,
		};
	}

	return {
		ts: typeof obj.ts === 'number' ? obj.ts : Date.now(),
		level: inferLevel(obj),
		component: inferComponentFromFile(currentFile) ?? 'unknown',
		event: typeof obj.k === 'string' ? obj.k : 'json',
		message: undefined,
		trace: {},
		data: obj,
		err: undefined,
		raw: obj,
	};
}

function matchesFilter(n, filters) {
	if (!n) return false;
	if (filters.minLevel && rank(n.level) < filters.minLevel) return false;
	if (filters.component && !n.component.includes(filters.component)) return false;
	if (filters.event && !n.event.includes(filters.event)) return false;
	const projectId =
		typeof n.trace?.projectId === 'string'
			? n.trace.projectId
			: typeof n.trace?.spaceId === 'string'
				? n.trace.spaceId
				: '';
	const runId = typeof n.trace?.runId === 'string' ? n.trace.runId : '';
	if (filters.project && projectId !== filters.project) return false;
	if (filters.run && runId !== filters.run) return false;
	return true;
}

function summarizeTrace(trace) {
	if (!trace || typeof trace !== 'object') return '';
	const parts = [];
	if (trace.projectId || trace.spaceId) {
		parts.push(`project=${trace.projectId ?? trace.spaceId}`);
	}
	if (trace.runId) parts.push(`r=${trace.runId}`);
	if (trace.sessionId) parts.push(`s=${trace.sessionId}`);
	if (trace.toolUseId) parts.push(`t=${trace.toolUseId}`);
	if (trace.requestId) parts.push(`req=${trace.requestId}`);
	return parts.join(' ');
}

function summarizeData(data) {
	if (!data || typeof data !== 'object') return '';
	const d = data;
	const parts = [];
	if (typeof d.toolName === 'string') parts.push(`tool=${d.toolName}`);
	if (typeof d.tool === 'string') parts.push(`tool=${d.tool}`);
	if (typeof d.phase === 'string') parts.push(`phase=${d.phase}`);
	if (typeof d.httpStatus === 'number') parts.push(`http=${d.httpStatus}`);
	if (typeof d.discordCode === 'number') parts.push(`discord=${d.discordCode}`);
	if (typeof d.chunks === 'number') parts.push(`chunks=${d.chunks}`);
	if (typeof d.sentExtraCount === 'number') parts.push(`extra=${d.sentExtraCount}`);
	if (typeof d.duration_ms === 'number') parts.push(`dur=${d.duration_ms}ms`);
	if (typeof d.total_cost_usd === 'number') parts.push(`cost=$${d.total_cost_usd.toFixed(4)}`);
	return parts.join(' ');
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
	console.log(usage());
	process.exit(0);
}

if (!args.project && args.space) {
	console.warn('[rex-log-viewer] --space is deprecated; use --project instead.');
}
if (!process.env.CP_WATCH_PROJECT && process.env.CP_WATCH_SPACE) {
	console.warn('[rex-log-viewer] CP_WATCH_SPACE is deprecated; use CP_WATCH_PROJECT instead.');
}

const filters = {
	component: args.component ?? process.env.CP_WATCH_COMPONENT ?? '',
	project:
		args.project ?? args.space ?? process.env.CP_WATCH_PROJECT ?? process.env.CP_WATCH_SPACE ?? '',
	run: args.run ?? process.env.CP_WATCH_RUN ?? '',
	event: args.event ?? process.env.CP_WATCH_EVENT ?? '',
	minLevel: minLevelFrom(args.level ?? process.env.CP_WATCH_LEVEL ?? ''),
	raw: Boolean(args.raw),
};

const c = colorFns(shouldColor(args));

let currentFile = '';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
rl.on('line', (line) => {
	const headerMatch = line.match(/^==>\s+(.+)\s+<==$/);
	if (headerMatch) {
		currentFile = headerMatch[1] ?? '';
		const label = currentFile ? (inferComponentFromFile(currentFile) ?? currentFile) : 'log';
		console.log(c.dim(`\n── ${label} ──`));
		return;
	}

	if (!line) return;

	let parsed = null;
	try {
		parsed = JSON.parse(line);
	} catch {
		parsed = null;
	}

	if (!parsed) {
		// best-effort formatting for legacy plain logs
		const prefixMatch = line.match(/^\[([^\]]+)\]\s*(.*)$/);
		const component =
			(prefixMatch ? prefixMatch[1] : undefined) ?? inferComponentFromFile(currentFile) ?? 'legacy';
		const msg = prefixMatch ? prefixMatch[2] : line;
		const lower = msg.toLowerCase();
		const level =
			lower.includes('fatal') || lower.includes('error')
				? 'error'
				: lower.includes('warn')
					? 'warn'
					: 'info';

		if (filters.minLevel && rank(level) < filters.minLevel) return;
		if (filters.component && !String(component).includes(filters.component)) return;
		if (filters.event && !'legacy'.includes(filters.event)) return;

		const lvlLabel =
			level === 'error' ? c.red('ERROR') : level === 'warn' ? c.yellow('WARN ') : c.green('INFO ');
		console.log(
			`${c.dim(fmtTime(Date.now()))} ${lvlLabel} ${c.cyan(component)} ${c.gray('legacy')} ${msg}`,
		);
		return;
	}

	const n = normalize(parsed, currentFile);
	if (!matchesFilter(n, filters)) return;

	if (filters.raw) {
		console.log(JSON.stringify(n.raw));
		return;
	}

	const lvl = n.level.toLowerCase();
	const lvlLabel =
		lvl === 'debug'
			? c.gray('DEBUG')
			: lvl === 'info'
				? c.green('INFO ')
				: lvl === 'warn'
					? c.yellow('WARN ')
					: c.red('ERROR');

	const traceSummary = summarizeTrace(n.trace);
	const dataSummary = summarizeData(n.data);

	const errMsg =
		n.err && typeof n.err.message === 'string' && n.err.message ? ` err="${n.err.message}"` : '';

	const msg = n.message ? ` ${n.message}` : '';
	const extras = [traceSummary, dataSummary].filter(Boolean).join(' ');
	const extrasPart = extras ? ` ${c.dim(extras)}` : '';

	console.log(
		`${c.dim(fmtTime(n.ts))} ${lvlLabel} ${c.cyan(n.component)} ${c.magenta(n.event)}${extrasPart}${msg}${errMsg}`,
	);
});

rl.on('close', () => {
	// noop
});

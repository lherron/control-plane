import { createHash } from 'node:crypto';
import type { CronJob, CronSchedule } from '@lherron/shared';
import * as cronParser from 'cron-parser';

type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w';

const DURATION_UNIT_MS: Record<DurationUnit, number> = {
	ms: 1,
	s: 1000,
	m: 60_000,
	h: 60 * 60_000,
	d: 24 * 60 * 60_000,
	w: 7 * 24 * 60 * 60_000,
};

const DURATION_ALIASES = new Map<string, DurationUnit>([
	['ms', 'ms'],
	['msec', 'ms'],
	['millisecond', 'ms'],
	['milliseconds', 'ms'],
	['s', 's'],
	['sec', 's'],
	['second', 's'],
	['seconds', 's'],
	['m', 'm'],
	['min', 'm'],
	['minute', 'm'],
	['minutes', 'm'],
	['h', 'h'],
	['hr', 'h'],
	['hour', 'h'],
	['hours', 'h'],
	['d', 'd'],
	['day', 'd'],
	['days', 'd'],
	['w', 'w'],
	['week', 'w'],
	['weeks', 'w'],
]);

interface ParseDurationOptions {
	defaultUnit?: DurationUnit;
}

export function parseDurationMs(raw: string, options?: ParseDurationOptions): number {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) {
		throw new Error('Duration is empty');
	}

	const match = /^([0-9]+(?:\.[0-9]+)?)\s*([a-z]+)?$/.exec(trimmed);
	if (!match) {
		throw new Error(`Invalid duration format: ${raw}`);
	}

	const value = Number.parseFloat(match[1]);
	if (!Number.isFinite(value) || value <= 0) {
		throw new Error(`Duration must be > 0: ${raw}`);
	}

	const rawUnit = match[2] ?? options?.defaultUnit ?? 'ms';
	const unit = DURATION_ALIASES.get(rawUnit) ?? (rawUnit as DurationUnit);
	const factor = DURATION_UNIT_MS[unit];
	if (!factor) {
		throw new Error(`Unsupported duration unit: ${rawUnit}`);
	}

	const result = Math.round(value * factor);
	if (!Number.isFinite(result) || result <= 0) {
		throw new Error(`Invalid duration value: ${raw}`);
	}
	return result;
}

export function parseAbsoluteTimeMs(raw: string): number {
	const trimmed = raw.trim();
	if (!trimmed) {
		throw new Error('Absolute time is empty');
	}

	if (/^[0-9]+$/.test(trimmed)) {
		const ms = Number.parseInt(trimmed, 10);
		if (!Number.isFinite(ms) || ms <= 0) {
			throw new Error(`Invalid epoch milliseconds: ${raw}`);
		}
		return ms;
	}

	let normalized = trimmed;
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
		normalized = `${trimmed}T00:00:00Z`;
	} else {
		const hasTimezone = /(?:z|[+-]\d{2}:\d{2})$/i.test(trimmed);
		const hasTimeComponent = /[t\s]\d{2}:\d{2}/i.test(trimmed);
		if (hasTimeComponent && !hasTimezone) {
			normalized = `${trimmed.replace(' ', 'T')}Z`;
		}
	}

	const parsed = Date.parse(normalized);
	if (Number.isNaN(parsed)) {
		throw new Error(`Invalid absolute time: ${raw}`);
	}
	return parsed;
}

export function computeEveryNextRunAtMs(everyMs: number, anchorMs: number, nowMs: number): number {
	if (!Number.isFinite(everyMs) || everyMs <= 0) {
		throw new Error(`everyMs must be > 0, got: ${everyMs}`);
	}
	if (!Number.isFinite(anchorMs)) {
		throw new Error(`anchorMs must be finite, got: ${anchorMs}`);
	}
	if (!Number.isFinite(nowMs)) {
		throw new Error(`nowMs must be finite, got: ${nowMs}`);
	}
	if (nowMs < anchorMs) {
		return anchorMs;
	}
	const elapsed = nowMs - anchorMs;
	const periods = Math.floor(elapsed / everyMs) + 1;
	return anchorMs + periods * everyMs;
}

export function computeStaggerOffsetMs(jobId: string, staggerMs: number): number {
	if (!Number.isFinite(staggerMs) || staggerMs <= 0) return 0;
	const digest = createHash('sha256').update(jobId).digest();
	const u32 = digest.readUInt32BE(0);
	return u32 % Math.floor(staggerMs);
}

function defaultStaggerForCronExpr(expr: string): number {
	const parts = expr.trim().split(/\s+/);
	if (parts.length < 5) return 0;
	const minute = parts[0];
	const hour = parts[1];
	const isTopOfHour =
		(minute === '0' || minute === '00') && (hour === '*' || /^\*\/\d+$/.test(hour));
	return isTopOfHour ? 5 * 60_000 : 0;
}

function parseCronNextAtMs(
	expr: string,
	currentDateMs: number,
	timezone?: string,
): number | undefined {
	const options: Record<string, unknown> = { currentDate: new Date(currentDateMs) };
	if (timezone) options.tz = timezone;

	const api = cronParser as unknown as {
		parseExpression?: (
			expression: string,
			options?: Record<string, unknown>,
		) => {
			next: () => { getTime: () => number };
		};
		CronExpressionParser?: {
			parse: (
				expression: string,
				options?: Record<string, unknown>,
			) => {
				next: () => { getTime: () => number };
			};
		};
	};

	if (typeof api.parseExpression === 'function') {
		const interval = api.parseExpression(expr, options);
		return interval.next().getTime();
	}

	if (api.CronExpressionParser && typeof api.CronExpressionParser.parse === 'function') {
		const interval = api.CronExpressionParser.parse(expr, options);
		return interval.next().getTime();
	}

	throw new Error('cron-parser API is unavailable');
}

export function computeStaggeredCronNextRunAtMs(options: {
	jobId: string;
	expr: string;
	nowMs: number;
	timezone?: string;
	staggerMs?: number;
}): number {
	const effectiveStaggerMs =
		options.staggerMs && options.staggerMs > 0
			? Math.floor(options.staggerMs)
			: defaultStaggerForCronExpr(options.expr);
	const offsetMs = computeStaggerOffsetMs(options.jobId, effectiveStaggerMs);
	const shiftedNowMs = options.nowMs - offsetMs;

	let nextBase = parseCronNextAtMs(options.expr, shiftedNowMs, options.timezone);
	if (nextBase === undefined) {
		const rounded = Math.ceil(shiftedNowMs / 1000) * 1000;
		nextBase = parseCronNextAtMs(options.expr, rounded, options.timezone);
	}
	if (nextBase === undefined) {
		throw new Error(`Failed to compute cron next run for expr: ${options.expr}`);
	}

	return nextBase + offsetMs;
}

export function computeJobNextRunAtMs(job: CronJob, nowMs = Date.now()): number | undefined {
	if (!job.enabled) return undefined;

	switch (job.schedule.kind) {
		case 'every': {
			const everyMs = parseDurationMs(job.schedule.every, { defaultUnit: 'm' });
			const anchorMs = job.schedule.anchorMs ?? job.createdAt;
			return computeEveryNextRunAtMs(everyMs, anchorMs, nowMs);
		}
		case 'at': {
			const atMs = parseAbsoluteTimeMs(job.schedule.at);
			return job.state.lastStatus === 'ok' ? undefined : atMs;
		}
		case 'cron': {
			return computeStaggeredCronNextRunAtMs({
				jobId: job.jobId,
				expr: job.schedule.expr,
				nowMs,
				timezone: job.schedule.timezone,
				staggerMs: job.schedule.staggerMs,
			});
		}
		default: {
			const exhaustive: never = job.schedule;
			throw new Error(`Unknown schedule kind: ${(exhaustive as CronSchedule).kind}`);
		}
	}
}

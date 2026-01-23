import { RalphReportSchema } from './schemas.js';
import type { RalphReport } from './schemas.js';

export type ExtractRalphReportResult =
	| { ok: true; report: RalphReport; rawJson: string }
	| { ok: false; error: string };

export function extractTaggedJsonReport(text: string, tagName: string): ExtractRalphReportResult {
	const openTag = `<${tagName}>`;
	const closeTag = `</${tagName}>`;
	const start = text.lastIndexOf(openTag);
	if (start === -1) return { ok: false, error: `Missing ${openTag} tag` };
	const end = text.indexOf(closeTag, start + openTag.length);
	if (end === -1) return { ok: false, error: `Missing ${closeTag} tag` };
	const raw = text.slice(start + openTag.length, end).trim();
	if (!raw) return { ok: false, error: 'Empty report payload' };

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (e) {
		return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
	}

	const zres = RalphReportSchema.safeParse(parsed);
	if (!zres.success) {
		return { ok: false, error: `Report schema mismatch: ${zres.error.message}` };
	}
	return { ok: true, report: zres.data, rawJson: raw };
}

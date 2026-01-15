const TRUNCATION_SUFFIX = '\n\u2026(truncated)';

export function truncateText(
	value: string,
	maxBytes: number,
): { value: string; truncated: boolean } {
	const buf = Buffer.from(value, 'utf8');
	if (buf.length <= maxBytes) return { value, truncated: false };
	const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');
	const sliceBytes = Math.max(0, maxBytes - suffixBytes);
	const sliced = buf.subarray(0, sliceBytes).toString('utf8');
	return { value: `${sliced}${TRUNCATION_SUFFIX}`, truncated: true };
}

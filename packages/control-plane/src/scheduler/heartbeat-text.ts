const HEARTBEAT_OK_TOKEN = 'HEARTBEAT_OK';
const NO_REPLY_TOKEN = 'NO_REPLY';

const EMPTY_CHECKBOX_PATTERNS = [/^[-*+]\s*\[\s?\]\s*$/i, /^\d+\.\s*\[\s?\]\s*$/i];

export function isHeartbeatContentEffectivelyEmpty(content: string): boolean {
	const lines = content
		.split(/\r?\n/g)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);

	if (lines.length === 0) return true;

	for (const line of lines) {
		// Ignore markdown headings regardless of heading text.
		if (/^#{1,6}\s*.*$/.test(line)) continue;
		if (EMPTY_CHECKBOX_PATTERNS.some((pattern) => pattern.test(line))) continue;
		if (/^[-*+]\s*$/.test(line)) continue;
		return false;
	}

	return true;
}

export function stripHeartbeatToken(text: string, options?: { ackMaxChars?: number }): string {
	const ackMaxChars = options?.ackMaxChars ?? 300;
	const trimmed = text.trim();
	if (!trimmed) return '';

	const withoutToken = trimmed.replace(/^HEARTBEAT_OK\b[\s:.-]*/i, '').trim();
	if (withoutToken.length === 0) return '';

	// OpenClaw behavior: short suffix after HEARTBEAT_OK is treated as an ack.
	if (/^HEARTBEAT_OK\b/i.test(trimmed) && withoutToken.length <= ackMaxChars) {
		return '';
	}

	return withoutToken;
}

export function isSilentReplyText(text: string, options?: { ackMaxChars?: number }): boolean {
	const trimmed = text.trim();
	if (!trimmed) return true;
	if (/^NO_REPLY\b/i.test(trimmed) || /\bNO_REPLY$/i.test(trimmed)) {
		return true;
	}
	if (/^HEARTBEAT_OK\b/i.test(trimmed)) {
		return stripHeartbeatToken(trimmed, options).length === 0;
	}
	return false;
}

export { HEARTBEAT_OK_TOKEN, NO_REPLY_TOKEN };

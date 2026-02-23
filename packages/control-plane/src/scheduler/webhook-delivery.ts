import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;

export interface WebhookSafetyOptions {
	hostAllowlist?: string[];
	allowPrivateIp?: boolean;
	timeoutMs?: number;
}

function normalizeAllowlist(values?: string[]): Set<string> {
	const set = new Set<string>();
	for (const value of values ?? []) {
		const normalized = value.trim().toLowerCase();
		if (normalized) set.add(normalized);
	}
	return set;
}

function isPrivateIpv4(ip: string): boolean {
	const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
	if (
		parts.length !== 4 ||
		parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
	) {
		return false;
	}
	const [a, b] = parts;
	if (a === 10) return true;
	if (a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 0) return true;
	return false;
}

function isPrivateIpv6(ip: string): boolean {
	const normalized = ip.toLowerCase();
	if (normalized === '::1' || normalized === '::') return true;
	if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7
	if (normalized.startsWith('fe8') || normalized.startsWith('fe9')) return true; // fe80::/10
	if (normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
	return false;
}

function isPrivateIp(ip: string): boolean {
	const family = isIP(ip);
	if (family === 4) return isPrivateIpv4(ip);
	if (family === 6) return isPrivateIpv6(ip);
	return false;
}

async function resolveHostAddresses(hostname: string): Promise<string[]> {
	if (isIP(hostname)) return [hostname];
	const resolved = await lookup(hostname, { all: true, verbatim: true });
	return resolved.map((entry) => entry.address);
}

export async function postWebhookJson(
	target: string,
	payload: unknown,
	options?: WebhookSafetyOptions & { token?: string },
): Promise<{ ok: true; status: number }> {
	const parsed = new URL(target);
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Unsupported webhook protocol: ${parsed.protocol}`);
	}

	const allowlist = normalizeAllowlist(options?.hostAllowlist);
	if (allowlist.size > 0 && !allowlist.has(parsed.hostname.toLowerCase())) {
		throw new Error(`Webhook host is not allowlisted: ${parsed.hostname}`);
	}

	const allowPrivateIp = options?.allowPrivateIp ?? false;
	if (!allowPrivateIp) {
		const addresses = await resolveHostAddresses(parsed.hostname);
		for (const address of addresses) {
			if (isPrivateIp(address)) {
				throw new Error(`Webhook target resolves to private address: ${address}`);
			}
		}
	}

	const timeoutMs = Math.max(1000, options?.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS);
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
	};
	if (options?.token) {
		headers.Authorization = `Bearer ${options.token}`;
	}

	const response = await fetch(parsed, {
		method: 'POST',
		headers,
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) {
		const body = await response.text().catch(() => '');
		const preview = body ? body.slice(0, 300) : '';
		throw new Error(
			`Webhook POST failed with status ${response.status}${preview ? `: ${preview}` : ''}`,
		);
	}

	log.debug('cp.cron.webhook.sent', {
		message: 'Webhook delivery sent',
		data: { host: parsed.hostname, status: response.status },
	});
	return { ok: true, status: response.status };
}

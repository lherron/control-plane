import type { GlobalOptions } from './global-options.js';

/**
 * Legacy fetch function for backward compatibility
 * @deprecated Use fetchJson instead
 */
export async function rexFetchJson<T>(
	path: string,
	opts?: { method?: string; body?: unknown; token?: string; baseUrl?: string },
): Promise<T> {
	const baseUrl = (opts?.baseUrl || process.env.CP_URL || 'http://127.0.0.1:18420').replace(
		/\/$/,
		'',
	);
	const url = `${baseUrl}${path}`;
	const res = await fetch(url, {
		method: opts?.method ?? 'GET',
		headers: {
			'content-type': 'application/json',
			...(opts?.token ? { 'x-cp-token': opts.token } : {}),
		},
		body: opts?.body ? JSON.stringify(opts.body) : undefined,
	});

	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`${opts?.method ?? 'GET'} ${path} failed (${res.status}): ${text}`);
	}

	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

/**
 * Build a query string from an object of parameters
 * @param params - Object containing query parameters
 * @returns Query string (with leading ?) or empty string
 */
export function buildQueryString(
	params?: Record<string, string | number | boolean | undefined>,
): string {
	if (!params) return '';

	const entries = Object.entries(params)
		.filter(([_, value]) => value !== undefined)
		.map(([key, value]) => [key, String(value)] as [string, string]);

	if (entries.length === 0) return '';

	const searchParams = new URLSearchParams(entries);
	return `?${searchParams.toString()}`;
}

/**
 * Enhanced fetch function for JSON responses
 * @param path - API path (e.g., '/api/v1/resource')
 * @param options - Request options
 * @returns Parsed JSON response
 */
export async function fetchJson<T>(
	path: string,
	options: {
		method?: string;
		body?: unknown;
		globalOpts?: GlobalOptions;
		query?: Record<string, string | number | boolean | undefined>;
	} = {},
): Promise<T> {
	const { method = 'GET', body, globalOpts = {}, query } = options;

	// Build base URL
	const baseUrl = (globalOpts.url || process.env.CP_URL || 'http://127.0.0.1:18420').replace(
		/\/$/,
		'',
	);

	// Build full URL with query string
	const queryString = buildQueryString(query);
	const url = `${baseUrl}${path}${queryString}`;

	// Build headers
	const headers: Record<string, string> = {
		'content-type': 'application/json',
	};

	// Add authentication token
	const token = globalOpts.token || process.env.CP_TOKEN;
	if (token) {
		headers['x-cp-token'] = token;
	}

	// Add actor header if provided
	if (globalOpts.actor) {
		headers['x-cp-actor'] = globalOpts.actor;
	}

	// Make request
	const res = await fetch(url, {
		method,
		headers,
		body: body ? JSON.stringify(body) : undefined,
	});

	// Handle errors
	if (!res.ok) {
		let errorMessage = `${method} ${path} failed (${res.status})`;

		if (globalOpts.failWithBody) {
			const text = await res.text().catch(() => '');
			if (text) {
				errorMessage += `: ${text}`;
			}
		}

		throw new Error(errorMessage);
	}

	// Handle 204 No Content
	if (res.status === 204) {
		return undefined as T;
	}

	// Parse and return JSON
	return (await res.json()) as T;
}

/**
 * Enhanced fetch function for text responses (e.g., streaming endpoints)
 * @param path - API path (e.g., '/api/v1/resource')
 * @param options - Request options
 * @returns Text response
 */
export async function fetchText(
	path: string,
	options: {
		method?: string;
		body?: unknown;
		globalOpts?: GlobalOptions;
		query?: Record<string, string | number | boolean | undefined>;
	} = {},
): Promise<string> {
	const { method = 'GET', body, globalOpts = {}, query } = options;

	// Build base URL
	const baseUrl = (globalOpts.url || process.env.CP_URL || 'http://127.0.0.1:18420').replace(
		/\/$/,
		'',
	);

	// Build full URL with query string
	const queryString = buildQueryString(query);
	const url = `${baseUrl}${path}${queryString}`;

	// Build headers
	const headers: Record<string, string> = {
		'content-type': 'application/json',
	};

	// Add authentication token
	const token = globalOpts.token || process.env.CP_TOKEN;
	if (token) {
		headers['x-cp-token'] = token;
	}

	// Add actor header if provided
	if (globalOpts.actor) {
		headers['x-cp-actor'] = globalOpts.actor;
	}

	// Make request
	const res = await fetch(url, {
		method,
		headers,
		body: body ? JSON.stringify(body) : undefined,
	});

	// Handle errors
	if (!res.ok) {
		let errorMessage = `${method} ${path} failed (${res.status})`;

		if (globalOpts.failWithBody) {
			const text = await res.text().catch(() => '');
			if (text) {
				errorMessage += `: ${text}`;
			}
		}

		throw new Error(errorMessage);
	}

	// Handle 204 No Content
	if (res.status === 204) {
		return '';
	}

	// Return text
	return await res.text();
}

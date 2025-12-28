import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	listSpaces,
	materializeSpace,
	setAuthToken,
	getConfig,
	ApiError,
} from './api-client';

const jsonResponse = (body: unknown, status = 200) =>
	({
		ok: status >= 200 && status < 300,
		status,
		statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
		text: async () => (body === null ? '' : JSON.stringify(body)),
	} as Response);

describe('spaces api-client', () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		setAuthToken(null);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('injects auth header when token set', async () => {
		setAuthToken('token-123');
		fetchMock.mockResolvedValueOnce(jsonResponse([]));

		await listSpaces();

		const [, options] = fetchMock.mock.calls[0] ?? [];
		const headers = options?.headers as Headers;
		expect(headers.get('x-rex-token')).toBe('token-123');
		expect(headers.get('Content-Type')).toBe('application/json');
	});

	it('calls materialize with correct payload', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ outputDir: '/tmp/out' }));

		await materializeSpace('demo', { outputDir: '/tmp/out', format: 'plugin', clean: true });

		const [url, options] = fetchMock.mock.calls[0] ?? [];
		expect(url).toBe('/api/spaces/demo/materialize');
		expect(options?.method).toBe('POST');
		expect(options?.body).toBe(JSON.stringify({ outputDir: '/tmp/out', format: 'plugin', clean: true }));
	});

	it('returns config payload', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({ catalogDir: '/tmp/c', spacesDir: '/tmp/s', tempDir: '/tmp/t' })
		);

		const config = await getConfig();
		expect(config.catalogDir).toBe('/tmp/c');
	});

	it('throws ApiError on non-200 responses', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Nope' }, 401));

		await expect(listSpaces()).rejects.toBeInstanceOf(ApiError);
	});
});

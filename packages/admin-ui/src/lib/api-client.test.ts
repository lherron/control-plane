import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	askProject,
	createProjectCode,
	dematerializeProject,
	getProjectIntegrity,
	getProjectRoster,
	listProjects,
	materializeProject,
	previewSessionPrompt,
	setAuthToken,
} from './api-client';

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

describe('api-client', () => {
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

	it('injects auth + content headers when token set', async () => {
		setAuthToken('token-123');
		fetchMock.mockResolvedValueOnce(jsonResponse({ projects: [] }));

		await listProjects();

		const [, options] = fetchMock.mock.calls[0];
		const headers = options?.headers as Headers;
		expect(headers.get('x-cp-token')).toBe('token-123');
		expect(headers.get('Content-Type')).toBe('application/json');
	});

	it('handles wrapped space list responses', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				projects: [{ projectId: 'p1', rootDir: '/tmp', createdAt: new Date().toISOString() }],
			}),
		);

		const result = await listProjects();

		expect(result).toHaveLength(1);
		expect(result[0]?.projectId).toBe('p1');
	});

	it('sends materialize options payload', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				manifest: {
					version: 1,
					projectId: 'proj-1',
					generatedAt: Date.now(),
					entries: [],
				},
			}),
		);

		await materializeProject('proj-1', { outputDir: '/tmp/materialized' });

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-1/materialize');
		expect(options?.method).toBe('POST');
		expect(options?.body).toBe(JSON.stringify({ outputDir: '/tmp/materialized' }));
	});

	it('sends dematerialize options payload', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				projectId: 'proj-2',
				manifestPath: '/tmp/materialized/manifest.json',
				created: [],
				updated: [],
				deleted: [],
				unchanged: [],
				systemPromptUpdated: false,
			}),
		);

		await dematerializeProject('proj-2', { inputDir: '/tmp/materialized', deleteMissing: true });

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-2/dematerialize');
		expect(options?.method).toBe('POST');
		expect(options?.body).toBe(
			JSON.stringify({ inputDir: '/tmp/materialized', deleteMissing: true }),
		);
	});

	it('hits integrity endpoint', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ projectId: 'proj-3', issues: [] }));

		await getProjectIntegrity('proj-3');

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-3/integrity');
		expect(options?.method).toBeUndefined();
	});

	it('creates space code entries', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				success: true,
				codeId: 'code-1',
				contentHash: 'hash',
				compiled: true,
			}),
		);

		await createProjectCode('proj-4', {
			kind: 'skill',
			name: 'skill-a',
			markdown: '---\nname: skill-a\ndescription: Skill A\n---\n',
			enabled: true,
			priority: 0,
		} as Parameters<typeof createProjectCode>[1]);

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-4/code');
		expect(options?.method).toBe('POST');
		expect(options?.body).toContain('"kind":"skill"');
	});

	it('previews session prompt via POST', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				sessionId: 'sess-1',
				runId: 'run-1',
				projectId: 'proj-1',
				cwd: '/tmp',
				basePrompt: 'Base prompt',
				composedPrompt: 'Hello',
				requestMessages: [],
				timestamp: Date.now(),
				tokenEstimate: 128,
			}),
		);

		await previewSessionPrompt('sess-1', { userPrompt: 'test prompt' });

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/sessions/sess-1/prompt/preview');
		expect(options?.method).toBe('POST');
		expect(options?.body).toBe(JSON.stringify({ userPrompt: 'test prompt' }));
	});

	it('fetches project roster', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				roster: null,
				view: { members: [] },
			}),
		);

		await getProjectRoster('proj-5');

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-5/roster');
		expect(options?.method).toBeUndefined();
	});

	it('asks project via POST', async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				runId: 'run-1',
				sessionId: 'session-1',
				status: 'queued',
				projectId: 'proj-6',
				roleName: 'oracle',
				memberId: 'member-1',
				kind: 'ask',
				workspaceId: 'proj-6',
			}),
		);

		await askProject('proj-6', { prompt: 'What changed?' });

		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe('/admin/projects/proj-6/ask');
		expect(options?.method).toBe('POST');
		expect(options?.body).toBe(JSON.stringify({ prompt: 'What changed?' }));
	});
});

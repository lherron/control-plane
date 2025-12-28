import type {
	ArchivePackResult,
	ArchiveUnpackResult,
	ArchiveValidateResult,
	CatalogItemDetail,
	CatalogItemSummary,
	CatalogItemType,
	FileReadResponse,
	IntegrityResult,
	JobEvent,
	JobStatus,
	MaterializeManifest,
	ResolvedMerge,
	SpaceDetail,
	SpaceSummary,
	SpacesApiConfig,
} from '@lherron/spaces-shared';

const API_BASE = import.meta.env.VITE_SPACES_API_BASE || '';

let authToken: string | null = null;

export function setAuthToken(token: string | null) {
	authToken = token;
}

export function clearAuthToken() {
	authToken = null;
}

export class ApiError extends Error {
	status: number;
	statusText: string;

	constructor(status: number, statusText: string, message?: string) {
		super(message || `API Error: ${status} ${statusText}`);
		this.name = 'ApiError';
		this.status = status;
		this.statusText = statusText;
	}

	get isUnauthorized(): boolean {
		return this.status === 401;
	}
}

async function fetchWithAuth<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
	const headers = new Headers(options.headers);
	if (authToken) {
		headers.set('x-rex-token', authToken);
	}
	if (!headers.has('Content-Type')) {
		headers.set('Content-Type', 'application/json');
	}

	const response = await fetch(`${API_BASE}${endpoint}`, {
		...options,
		headers,
	});

	if (!response.ok) {
		let message: string | undefined;
		try {
			const body = await response.json();
			message = body.error || body.message;
		} catch {
			// ignore
		}
		throw new ApiError(response.status, response.statusText, message);
	}

	const text = await response.text();
	if (!text) {
		return {} as T;
	}
	return JSON.parse(text) as T;
}

export async function testConnection(): Promise<boolean> {
	try {
		await fetchWithAuth('/api/config');
		return true;
	} catch {
		return false;
	}
}

export async function getConfig(): Promise<SpacesApiConfig> {
	return fetchWithAuth('/api/config');
}

export async function updateConfig(payload: Partial<SpacesApiConfig>): Promise<void> {
	await fetchWithAuth('/api/config', {
		method: 'PATCH',
		body: JSON.stringify(payload),
	});
}

export async function listSpaces(): Promise<SpaceSummary[]> {
	return fetchWithAuth('/api/spaces');
}

export async function createSpace(payload: { name: string; description?: string }): Promise<SpaceDetail> {
	return fetchWithAuth('/api/spaces', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function getSpace(name: string): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}`);
}

export async function updateSpace(name: string, payload: { description?: string }): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}`, {
		method: 'PATCH',
		body: JSON.stringify(payload),
	});
}

export async function deleteSpace(name: string): Promise<void> {
	await fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export async function getSpaceIntegrity(name: string): Promise<IntegrityResult> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}/integrity`);
}

export async function addSpaceRefs(name: string, refs: string[]): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}/refs`, {
		method: 'POST',
		body: JSON.stringify({ refs }),
	});
}

export async function removeSpaceRef(name: string, ref: string): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}/refs`, {
		method: 'DELETE',
		body: JSON.stringify({ ref }),
	});
}

export async function createLocalItem(
	name: string,
	type: CatalogItemType,
	payload: { name: string; description?: string; events?: string[] }
): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(name)}/local/${type}`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function updateLocalItem(
	space: string,
	type: CatalogItemType,
	name: string,
	payload: { newName?: string; path?: string; description?: string; events?: string[] }
): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/local/${type}/${encodeURIComponent(name)}`, {
		method: 'PATCH',
		body: JSON.stringify(payload),
	});
}

export async function deleteLocalItem(
	space: string,
	type: CatalogItemType,
	name: string,
	deleteFiles = false
): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/local/${type}/${encodeURIComponent(name)}`, {
		method: 'DELETE',
		body: JSON.stringify({ deleteFiles }),
	});
}

export async function readSpaceFile(space: string, path: string): Promise<FileReadResponse> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/file?path=${encodeURIComponent(path)}`);
}

export async function writeSpaceFile(space: string, payload: { path: string; content: string; etag?: string }): Promise<void> {
	await fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/file`, {
		method: 'PUT',
		body: JSON.stringify(payload),
	});
}

export async function promoteLocalItem(space: string, payload: { type: CatalogItemType; name: string; catalogId?: string; overwrite?: boolean }): Promise<void> {
	await fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/promote`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function injectCatalogItem(space: string, payload: { catalogRef: string; asLocalName?: string; overwrite?: boolean }): Promise<SpaceDetail> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/inject`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function materializeSpace(
	space: string,
	payload: { outputDir?: string; format?: 'plugin' | 'standalone'; clean?: boolean }
): Promise<MaterializeManifest> {
	return fetchWithAuth(`/api/spaces/${encodeURIComponent(space)}/materialize`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function listCatalog(type?: CatalogItemType): Promise<CatalogItemSummary[]> {
	const query = type ? `?type=${type}` : '';
	return fetchWithAuth(`/api/catalog${query}`);
}

export async function getCatalogItem(type: CatalogItemType, id: string): Promise<CatalogItemDetail> {
	return fetchWithAuth(`/api/catalog/${type}/${encodeURIComponent(id)}`);
}

export async function createCatalogItem(
	type: CatalogItemType,
	payload: Partial<CatalogItemDetail> & { id: string }
): Promise<CatalogItemDetail> {
	return fetchWithAuth(`/api/catalog/${type}`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function updateCatalogItem(
	type: CatalogItemType,
	id: string,
	payload: Partial<CatalogItemDetail>
): Promise<CatalogItemDetail> {
	return fetchWithAuth(`/api/catalog/${type}/${encodeURIComponent(id)}`, {
		method: 'PUT',
		body: JSON.stringify(payload),
	});
}

export async function deleteCatalogItem(type: CatalogItemType, id: string): Promise<void> {
	await fetchWithAuth(`/api/catalog/${type}/${encodeURIComponent(id)}`, {
		method: 'DELETE',
	});
}

export async function listSkillResources(id: string) {
	return fetchWithAuth(`/api/catalog/skills/${encodeURIComponent(id)}/resources`);
}

export async function uploadSkillResource(id: string, payload: { path: string; contentBase64: string }) {
	return fetchWithAuth(`/api/catalog/skills/${encodeURIComponent(id)}/resources`, {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function deleteSkillResource(id: string, payload: { path: string }) {
	return fetchWithAuth(`/api/catalog/skills/${encodeURIComponent(id)}/resources`, {
		method: 'DELETE',
		body: JSON.stringify(payload),
	});
}

export async function resolveCompose(spaces: string[]): Promise<ResolvedMerge> {
	return fetchWithAuth('/api/compose/resolve', {
		method: 'POST',
		body: JSON.stringify({ spaces }),
	});
}

export async function materializeCompose(payload: { spaces: string[]; outputDir?: string; format?: 'plugin' | 'standalone'; clean?: boolean }): Promise<MaterializeManifest> {
	return fetchWithAuth('/api/compose/materialize', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function createMaterializeJob(payload: { spaces: string[]; outputDir?: string; format?: 'plugin' | 'standalone'; clean?: boolean }): Promise<{ id: string }> {
	return fetchWithAuth('/api/jobs/materialize', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function createResolveJob(payload: { spaces: string[] }): Promise<{ id: string }> {
	return fetchWithAuth('/api/jobs/resolve', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function getJob(id: string): Promise<JobStatus> {
	return fetchWithAuth(`/api/jobs/${encodeURIComponent(id)}`);
}

export function streamJobEvents(id: string, onEvent: (event: JobEvent) => void): () => void {
	const url = new URL(`${API_BASE}/api/jobs/${encodeURIComponent(id)}/events`, window.location.origin);
	if (authToken) {
		url.searchParams.set('token', authToken);
	}
	const eventSource = new EventSource(url.toString());
	const handler = (event: MessageEvent) => {
		try {
			const parsed = JSON.parse(event.data) as JobEvent;
			onEvent(parsed);
		} catch {
			// ignore
		}
	};
	(eventSource as EventSource).onmessage = handler;
	return () => eventSource.close();
}

export async function packArchive(payload: { space: string; outputPath?: string; createdBy?: string }): Promise<ArchivePackResult> {
	return fetchWithAuth('/api/archives/pack', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function validateArchive(payload: { archivePath: string }): Promise<ArchiveValidateResult> {
	return fetchWithAuth('/api/archives/validate', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function unpackArchive(payload: { archivePath: string; space: string; overwrite?: boolean }): Promise<ArchiveUnpackResult> {
	return fetchWithAuth('/api/archives/unpack', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export async function startTerminalSession(payload: { command: string; args?: string[]; cwd?: string; cols?: number; rows?: number; env?: Record<string, string> }): Promise<{ id: string }> {
	return fetchWithAuth('/api/terminal/start', {
		method: 'POST',
		body: JSON.stringify(payload),
	});
}

export function terminalWebSocketUrl(sessionId: string): string {
	const base = API_BASE || window.location.origin;
	const url = new URL(base);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	url.pathname = '/api/terminal/ws';
	url.searchParams.set('sessionId', sessionId);
	return url.toString();
}

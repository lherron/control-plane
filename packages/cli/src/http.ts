export async function rexFetchJson<T>(
	path: string,
	opts?: { method?: string; body?: unknown; token?: string; baseUrl?: string },
): Promise<T> {
	const baseUrl = (opts?.baseUrl || process.env.REX_CP_URL || 'http://127.0.0.1:7420').replace(
		/\/$/,
		'',
	);
	const url = `${baseUrl}${path}`;
	const res = await fetch(url, {
		method: opts?.method ?? 'GET',
		headers: {
			'content-type': 'application/json',
			...(opts?.token ? { 'x-rex-token': opts.token } : {}),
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

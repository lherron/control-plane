import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULT_CONSUL_CACHE_TTL_MS, DEFAULT_CONSUL_PREFIX } from './config.js';

const execFileAsync = promisify(execFile);

export class ConsulClient {
	private readonly prefix: string;
	private readonly cacheTtlMs: number;
	private readonly httpAddr?: string;
	private readonly token?: string;
	private readonly cache = new Map<string, { value?: string; expiresAt: number }>();

	constructor() {
		this.prefix = process.env.CP_CONSUL_PREFIX ?? DEFAULT_CONSUL_PREFIX;
		this.cacheTtlMs =
			Number.parseInt(process.env.CP_CONSUL_CACHE_TTL_MS || '', 10) || DEFAULT_CONSUL_CACHE_TTL_MS;
		this.httpAddr = process.env.CP_CONSUL_HTTP_ADDR ?? process.env.CONSUL_HTTP_ADDR;
		this.token = process.env.CP_CONSUL_HTTP_TOKEN ?? process.env.CONSUL_HTTP_TOKEN;
	}

	async get(key: string): Promise<string | undefined> {
		const path = `${this.prefix}/${key}`;
		const now = Date.now();
		const cached = this.cache.get(path);
		if (cached && cached.expiresAt > now) return cached.value;

		const value = await this.fetchValue(path);
		this.cache.set(path, { value, expiresAt: now + this.cacheTtlMs });
		return value;
	}

	private async fetchValue(path: string): Promise<string | undefined> {
		const fromHttp = await this.fetchViaHttp(path);
		if (fromHttp !== undefined) return fromHttp;
		return this.fetchViaCli(path);
	}

	private async fetchViaHttp(path: string): Promise<string | undefined> {
		if (!this.httpAddr) return undefined;
		try {
			const url = new URL(`/v1/kv/${path}`, this.httpAddr);
			url.searchParams.set('raw', '1');
			const res = await fetch(url, {
				headers: this.token ? { 'X-Consul-Token': this.token } : undefined,
			});
			if (!res.ok) return undefined;
			const text = (await res.text()).trim();
			return text || undefined;
		} catch {
			return undefined;
		}
	}

	private async fetchViaCli(path: string): Promise<string | undefined> {
		try {
			const { stdout } = await execFileAsync('consul', ['kv', 'get', path], {
				encoding: 'utf-8',
				maxBuffer: 1024 * 1024,
			});
			const value = stdout.trim();
			return value || undefined;
		} catch {
			return undefined;
		}
	}
}

export async function optionalConfig(
	consul: ConsulClient,
	consulKey: string,
	envFallback: string,
): Promise<string | undefined> {
	return (await consul.get(consulKey)) ?? process.env[envFallback];
}

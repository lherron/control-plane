export class TranspilerCache {
	private cache = new Map<string, Promise<unknown>>();

	async getOrCompile<T>(hash: string, compile: () => Promise<T>): Promise<T> {
		const existing = this.cache.get(hash) as Promise<T> | undefined;
		if (existing) return existing;
		const promise = compile();
		this.cache.set(hash, promise as Promise<unknown>);
		return promise;
	}
}

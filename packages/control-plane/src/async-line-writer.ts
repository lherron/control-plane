import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export class AsyncLineWriter {
	private pending: Promise<void> = Promise.resolve();
	private lastDir?: string;
	private closed = false;

	constructor(private readonly path: string) {}

	append(line: string): void {
		if (this.closed) return;
		const path = this.path;
		const dir = dirname(path);
		this.pending = this.pending
			.then(async () => {
				try {
					if (this.lastDir !== dir) {
						await mkdir(dir, { recursive: true });
						this.lastDir = dir;
					}
					await appendFile(path, line);
				} catch {
					// Best effort - logging/recording should never throw
				}
			})
			.catch(() => {
				// Swallow errors to keep queue alive
			});
	}

	touch(): void {
		if (this.closed) return;
		this.pending = this.pending
			.then(async () => {
				try {
					const dir = dirname(this.path);
					if (this.lastDir !== dir) {
						await mkdir(dir, { recursive: true });
						this.lastDir = dir;
					}
					await appendFile(this.path, '');
				} catch {
					// Best effort
				}
			})
			.catch(() => {
				// Swallow errors to keep queue alive
			});
	}

	async flush(): Promise<void> {
		await this.pending;
	}

	close(): void {
		this.closed = true;
	}
}

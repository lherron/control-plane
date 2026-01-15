import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LedgerEvent } from '@lherron/shared';

export class Ledger {
	private readonly buf: Array<LedgerEvent | undefined>;
	private idx = 0;
	private size = 0;

	constructor(private readonly capacity: number) {
		this.buf = new Array<LedgerEvent | undefined>(Math.max(1, capacity));
	}

	append(event: LedgerEvent): void {
		this.buf[this.idx] = event;
		this.idx = (this.idx + 1) % this.buf.length;
		this.size = Math.min(this.size + 1, this.buf.length);
	}

	tail(n: number): LedgerEvent[] {
		const take = Math.min(Math.max(0, n), this.size);
		const out: LedgerEvent[] = [];
		for (let i = take; i > 0; i--) {
			const idx = (this.idx - i + this.buf.length) % this.buf.length;
			const item = this.buf[idx];
			if (item) out.push(item);
		}
		return out;
	}

	async dumpJsonl(stateDir: string, filename?: string): Promise<string> {
		const path = join(stateDir, filename || `ledger-${Date.now()}.jsonl`);
		const lines = this.tail(this.size)
			.map((e) => JSON.stringify(e))
			.join('\n');
		await writeFile(path, `${lines}\n`);
		return path;
	}
}

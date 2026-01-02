import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

export interface StoredMediaMeta {
	id: string;
	filename?: string;
	mimeType?: string;
	size: number;
	createdAt: number;
}

export interface StoredMediaRecord extends StoredMediaMeta {
	dataPath: string;
	metaPath: string;
}

export function getDefaultStateDir(): string {
	return process.env.CP_STATE_DIR || join(os.homedir(), '.control-plane', 'state');
}

export function getMediaDir(stateDir = getDefaultStateDir()): string {
	return join(stateDir, 'media');
}

export function isValidMediaId(id: string): boolean {
	return /^[a-zA-Z0-9_-]+$/.test(id);
}

export function storeMediaBuffer(
	data: Buffer,
	options: { filename?: string; mimeType?: string; stateDir?: string } = {},
): StoredMediaRecord {
	const id = randomUUID();
	const mediaDir = getMediaDir(options.stateDir);
	mkdirSync(mediaDir, { recursive: true });

	const dataPath = join(mediaDir, `${id}.bin`);
	const metaPath = join(mediaDir, `${id}.json`);

	writeFileSync(dataPath, data);

	const meta: StoredMediaMeta = {
		id,
		filename: options.filename,
		mimeType: options.mimeType,
		size: data.length,
		createdAt: Date.now(),
	};

	writeFileSync(metaPath, JSON.stringify(meta));

	return { ...meta, dataPath, metaPath };
}

export function readMediaRecord(id: string, stateDir?: string): StoredMediaRecord | null {
	const mediaDir = getMediaDir(stateDir);
	const dataPath = join(mediaDir, `${id}.bin`);
	const metaPath = join(mediaDir, `${id}.json`);

	if (!existsSync(dataPath) || !existsSync(metaPath)) return null;

	let meta: StoredMediaMeta;
	try {
		meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as StoredMediaMeta;
	} catch {
		return null;
	}

	const size = meta.size ?? statSync(dataPath).size;
	return { ...meta, size, dataPath, metaPath };
}

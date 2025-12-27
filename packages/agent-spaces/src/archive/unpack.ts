/**
 * Unpack a .aspk archive into a space directory
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { ensureDir, atomicWrite } from '../fs/atomic.js';
import { ArchiveError } from '../errors.js';
import type { ArchiveMeta } from '../types.js';

// Parse tar header
function parseTarHeader(header: Buffer): {
	name: string;
	size: number;
	mtime: number;
	isDirectory: boolean;
	isEnd: boolean;
} | null {
	// Check for end of archive (all zeros)
	let allZeros = true;
	for (let i = 0; i < 512; i++) {
		if (header[i] !== 0) {
			allZeros = false;
			break;
		}
	}
	if (allZeros) {
		return { name: '', size: 0, mtime: 0, isDirectory: false, isEnd: true };
	}

	// Parse name (100 bytes)
	let nameEnd = 0;
	for (let i = 0; i < 100; i++) {
		if (header[i] === 0) {
			nameEnd = i;
			break;
		}
		nameEnd = i + 1;
	}
	const name = header.subarray(0, nameEnd).toString('utf8');

	// Parse size (12 bytes octal at offset 124)
	const sizeStr = header.subarray(124, 136).toString('ascii').trim().replace(/\0/g, '');
	const size = parseInt(sizeStr, 8) || 0;

	// Parse mtime (12 bytes octal at offset 136)
	const mtimeStr = header.subarray(136, 148).toString('ascii').trim().replace(/\0/g, '');
	const mtime = (parseInt(mtimeStr, 8) || 0) * 1000;

	// Parse type flag (1 byte at offset 156)
	const typeFlag = String.fromCharCode(header[156]);
	const isDirectory = typeFlag === '5';

	return { name, size, mtime, isDirectory, isEnd: false };
}

function padToBlock(size: number): number {
	const remainder = size % 512;
	return remainder === 0 ? 0 : 512 - remainder;
}

export interface UnpackResult {
	files: string[];
	meta: ArchiveMeta;
}

/**
 * Unpack a .aspk archive into a directory
 */
export async function unpackSpace(archivePath: string, outputDir: string): Promise<UnpackResult> {
	// Read and decompress
	const compressed = await readFile(archivePath);

	const { promisify } = await import('node:util');
	const { gunzip } = await import('node:zlib');
	const gunzipAsync = promisify(gunzip);

	let tarData: Buffer;
	try {
		tarData = await gunzipAsync(compressed);
	} catch (error) {
		throw new ArchiveError(
			'Failed to decompress archive',
			error instanceof Error ? error.message : String(error),
		);
	}

	// Parse tar
	const files: string[] = [];
	const metaFiles: Record<string, string> = {};
	let offset = 0;
	let contentHash = createHash('sha256');

	while (offset < tarData.length) {
		if (offset + 512 > tarData.length) break;

		const header = tarData.subarray(offset, offset + 512);
		const parsed = parseTarHeader(header);

		if (!parsed || parsed.isEnd) break;

		offset += 512;

		if (parsed.isDirectory) {
			continue;
		}

		if (parsed.size > 0) {
			const content = tarData.subarray(offset, offset + parsed.size);

			// Handle META files separately
			if (parsed.name.startsWith('META/')) {
				const metaName = parsed.name.replace('META/', '');
				metaFiles[metaName] = content.toString('utf8').trim();
			} else {
				// Write regular file
				const outputPath = join(outputDir, parsed.name);
				await ensureDir(dirname(outputPath));
				await atomicWrite(outputPath, content);
				files.push(parsed.name);

				contentHash.update(content);
			}

			offset += parsed.size;
			offset += padToBlock(parsed.size);
		}
	}

	// Build meta from META files
	const meta: ArchiveMeta = {
		version: metaFiles['version'] ?? '1.0.0',
		createdAt: metaFiles['created_at'] ?? new Date().toISOString(),
		createdBy: metaFiles['created_by'],
		checksum: metaFiles['checksum.sha256'] ?? '',
	};

	// Verify checksum if present
	if (meta.checksum) {
		const computedChecksum = contentHash.digest('hex');
		if (computedChecksum !== meta.checksum) {
			throw new ArchiveError(
				'Archive checksum mismatch',
				`Expected ${meta.checksum}, got ${computedChecksum}`,
			);
		}
	}

	return { files, meta };
}

/**
 * Validate an archive without extracting
 */
export async function validateArchive(archivePath: string): Promise<{
	valid: boolean;
	meta?: ArchiveMeta;
	error?: string;
}> {
	try {
		// Read and decompress
		const compressed = await readFile(archivePath);

		const { promisify } = await import('node:util');
		const { gunzip } = await import('node:zlib');
		const gunzipAsync = promisify(gunzip);

		const tarData = await gunzipAsync(compressed);

		// Parse tar to extract META
		const metaFiles: Record<string, string> = {};
		let offset = 0;
		let contentHash = createHash('sha256');

		while (offset < tarData.length) {
			if (offset + 512 > tarData.length) break;

			const header = tarData.subarray(offset, offset + 512);
			const parsed = parseTarHeader(header);

			if (!parsed || parsed.isEnd) break;

			offset += 512;

			if (parsed.isDirectory) continue;

			if (parsed.size > 0) {
				const content = tarData.subarray(offset, offset + parsed.size);

				if (parsed.name.startsWith('META/')) {
					const metaName = parsed.name.replace('META/', '');
					metaFiles[metaName] = content.toString('utf8').trim();
				} else {
					contentHash.update(content);
				}

				offset += parsed.size;
				offset += padToBlock(parsed.size);
			}
		}

		const meta: ArchiveMeta = {
			version: metaFiles['version'] ?? '1.0.0',
			createdAt: metaFiles['created_at'] ?? new Date().toISOString(),
			createdBy: metaFiles['created_by'],
			checksum: metaFiles['checksum.sha256'] ?? '',
		};

		// Verify checksum
		if (meta.checksum) {
			const computedChecksum = contentHash.digest('hex');
			if (computedChecksum !== meta.checksum) {
				return {
					valid: false,
					meta,
					error: `Checksum mismatch: expected ${meta.checksum}, got ${computedChecksum}`,
				};
			}
		}

		return { valid: true, meta };
	} catch (error) {
		return {
			valid: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

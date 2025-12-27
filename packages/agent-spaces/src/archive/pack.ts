/**
 * Pack a space into an archive file (.aspk)
 */

import { createWriteStream, createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, relative, basename } from 'node:path';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { listFilesRecursive } from '../fs/utils.js';
import { ensureDir, atomicWrite } from '../fs/atomic.js';
import { ArchiveError } from '../errors.js';

// Simple tar implementation for packing
// Format: [header (512 bytes)][content (padded to 512 bytes)]...

function createTarHeader(
	name: string,
	size: number,
	mtime: number,
	isDirectory: boolean,
): Buffer {
	const header = Buffer.alloc(512, 0);

	// Name (100 bytes)
	const nameBytes = Buffer.from(name, 'utf8');
	nameBytes.copy(header, 0, 0, Math.min(nameBytes.length, 100));

	// Mode (8 bytes, octal)
	const mode = isDirectory ? '0000755' : '0000644';
	header.write(mode.padStart(7, '0') + ' ', 100, 8, 'ascii');

	// UID (8 bytes, octal)
	header.write('0000000 ', 108, 8, 'ascii');

	// GID (8 bytes, octal)
	header.write('0000000 ', 116, 8, 'ascii');

	// Size (12 bytes, octal)
	const sizeStr = size.toString(8).padStart(11, '0') + ' ';
	header.write(sizeStr, 124, 12, 'ascii');

	// Mtime (12 bytes, octal)
	const mtimeSeconds = Math.floor(mtime / 1000);
	const mtimeStr = mtimeSeconds.toString(8).padStart(11, '0') + ' ';
	header.write(mtimeStr, 136, 12, 'ascii');

	// Checksum placeholder (8 spaces)
	header.write('        ', 148, 8, 'ascii');

	// Type flag (1 byte): '0' for file, '5' for directory
	header.write(isDirectory ? '5' : '0', 156, 1, 'ascii');

	// Calculate checksum (sum of all bytes in header, treating checksum field as spaces)
	let checksum = 0;
	for (let i = 0; i < 512; i++) {
		checksum += header[i];
	}

	// Write checksum (6 octal digits + null + space)
	const checksumStr = checksum.toString(8).padStart(6, '0') + '\0 ';
	header.write(checksumStr, 148, 8, 'ascii');

	// Magic (6 bytes) + version (2 bytes) for USTAR format
	header.write('ustar\0', 257, 6, 'ascii');
	header.write('00', 263, 2, 'ascii');

	return header;
}

function padToBlock(size: number): number {
	const remainder = size % 512;
	return remainder === 0 ? 0 : 512 - remainder;
}

export interface PackOptions {
	createdBy?: string;
}

/**
 * Pack a space directory into a .aspk archive
 */
export async function packSpace(
	spaceDir: string,
	outputPath: string,
	options: PackOptions = {},
): Promise<void> {
	const files = await listFilesRecursive(spaceDir);

	// Collect all file data
	const entries: Array<{
		relativePath: string;
		content: Buffer;
		mtime: number;
	}> = [];

	let totalHash = createHash('sha256');

	for (const file of files) {
		const relativePath = relative(spaceDir, file).replace(/\\/g, '/');
		const content = await readFile(file);
		const stats = await stat(file);

		entries.push({
			relativePath,
			content,
			mtime: stats.mtimeMs,
		});

		totalHash.update(content);
	}

	// Create META directory entries
	const metaVersion = '1.0.0';
	const metaCreatedAt = new Date().toISOString();
	const metaCreatedBy = options.createdBy ?? 'asp';
	const metaChecksum = totalHash.digest('hex');

	entries.push({
		relativePath: 'META/version',
		content: Buffer.from(metaVersion + '\n', 'utf8'),
		mtime: Date.now(),
	});
	entries.push({
		relativePath: 'META/created_at',
		content: Buffer.from(metaCreatedAt + '\n', 'utf8'),
		mtime: Date.now(),
	});
	entries.push({
		relativePath: 'META/created_by',
		content: Buffer.from(metaCreatedBy + '\n', 'utf8'),
		mtime: Date.now(),
	});
	entries.push({
		relativePath: 'META/checksum.sha256',
		content: Buffer.from(metaChecksum + '\n', 'utf8'),
		mtime: Date.now(),
	});

	// Build tar data
	const tarChunks: Buffer[] = [];

	for (const entry of entries) {
		const header = createTarHeader(entry.relativePath, entry.content.length, entry.mtime, false);
		tarChunks.push(header);
		tarChunks.push(entry.content);

		// Pad to 512-byte boundary
		const padding = padToBlock(entry.content.length);
		if (padding > 0) {
			tarChunks.push(Buffer.alloc(padding, 0));
		}
	}

	// Add two empty blocks to mark end of archive
	tarChunks.push(Buffer.alloc(1024, 0));

	const tarData = Buffer.concat(tarChunks);

	// Gzip compress
	const { promisify } = await import('node:util');
	const { gzip } = await import('node:zlib');
	const gzipAsync = promisify(gzip);

	const compressed = await gzipAsync(tarData);

	// Write to output
	await ensureDir(join(outputPath, '..').replace(/\/\.\.$/, ''));
	await atomicWrite(outputPath, compressed);
}

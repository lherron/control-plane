import { Type } from '@sinclair/typebox';
import type { ExtensionAPI } from '@mariozechner/pi-coding-agent';
import { storeMediaBuffer } from '@lherron/shared';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, resolve } from 'node:path';

const MIME_BY_EXT: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.mp4': 'video/mp4',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.pdf': 'application/pdf',
};

function resolveMimeType(filename: string | undefined, hint?: string): string | undefined {
	if (hint) return hint;
	if (!filename) return undefined;
	return MIME_BY_EXT[extname(filename).toLowerCase()];
}

function getBaseUrl(): string {
	const envUrl = process.env.CP_HTTP_URL;
	if (envUrl) return envUrl.replace(/\/+$/, '');
	const host = process.env.CP_HOST || '127.0.0.1';
	const port = process.env.CP_PORT || '18420';
	return `http://${host}:${port}`;
}

export default function registerDisplayMedia(pi: ExtensionAPI): void {
	pi.registerTool({
		name: 'display_media',
		label: 'display_media',
		description: 'Store a local file or URL as CP-hosted media and return a media_ref block.',
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: 'Local file path to attach' })),
			url: Type.Optional(Type.String({ description: 'Remote URL to fetch and attach' })),
			filename: Type.Optional(Type.String({ description: 'Override filename' })),
			mimeType: Type.Optional(Type.String({ description: 'Override MIME type' })),
			alt: Type.Optional(Type.String({ description: 'Alt text' })),
		}),

		async execute(_toolCallId, args, _onUpdate, ctx, signal) {
			const params = args as {
				path?: string;
				url?: string;
				filename?: string;
				mimeType?: string;
				alt?: string;
			};

			if ((params.path && params.url) || (!params.path && !params.url)) {
				throw new Error('Provide exactly one of path or url.');
			}

			const maxBytes =
				Number.parseInt(process.env.CP_MEDIA_MAX_BYTES || '', 10) || 25 * 1024 * 1024;

			let buffer: Buffer;
			let filename: string | undefined = params.filename;
			let mimeType: string | undefined = params.mimeType;

			if (params.path) {
				const resolvedPath = isAbsolute(params.path)
					? params.path
					: resolve(ctx.cwd, params.path);
				const stats = statSync(resolvedPath);
				if (!stats.isFile()) {
					throw new Error('Path is not a file.');
				}
				if (stats.size > maxBytes) {
					throw new Error(`File too large (${stats.size} bytes).`);
				}
				buffer = readFileSync(resolvedPath);
				filename = filename ?? basename(resolvedPath);
				mimeType = resolveMimeType(filename, mimeType);
			} else {
				const res = await fetch(params.url as string, { signal });
				if (!res.ok) {
					throw new Error(`Failed to fetch url (status ${res.status}).`);
				}
				const lengthHeader = res.headers.get('content-length');
				const contentLength = lengthHeader ? Number.parseInt(lengthHeader, 10) : undefined;
				if (contentLength && contentLength > maxBytes) {
					throw new Error(`Remote file too large (${contentLength} bytes).`);
				}
				buffer = Buffer.from(await res.arrayBuffer());
				if (buffer.length > maxBytes) {
					throw new Error(`Remote file too large (${buffer.length} bytes).`);
				}
				const contentType = res.headers.get('content-type') ?? undefined;
				mimeType = resolveMimeType(filename, mimeType ?? contentType);
				try {
					const parsed = new URL(params.url as string);
					const base = parsed.pathname.split('/').pop();
					if (!filename && base) filename = base;
				} catch {
					// ignore URL parse errors
				}
			}

			const record = storeMediaBuffer(buffer, {
				filename,
				mimeType,
				stateDir: process.env.CP_STATE_DIR,
			});

			const baseUrl = getBaseUrl();
			const url = `${baseUrl}/media/${record.id}`;

			return {
				content: [
					{ type: 'text', text: `Stored media ${record.filename ?? record.id}` },
					{
						type: 'media_ref',
						url,
						mimeType: record.mimeType ?? mimeType,
						filename: record.filename ?? filename,
						alt: params.alt,
					},
				],
				details: {
					id: record.id,
					url,
					filename: record.filename ?? filename,
					mimeType: record.mimeType ?? mimeType,
					size: record.size,
				},
			};
		},
	});
}

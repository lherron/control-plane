import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { AttachmentRef, ProjectId, RunId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

const MEDIA_SUBDIR = 'media';
const ATTACHMENTS_SUBDIR = 'attachments';

export interface ResolveAttachmentsOptions {
	stateDir: string;
	projectId: ProjectId;
	runId: RunId;
}

interface DownloadedAttachment {
	path: string;
	filename?: string;
	contentType?: string;
	sizeBytes?: number;
}

export async function resolveAttachmentRefs(
	attachments: AttachmentRef[] | undefined,
	options: ResolveAttachmentsOptions,
): Promise<AttachmentRef[] | undefined> {
	if (!attachments || attachments.length === 0) return attachments;

	const resolved: AttachmentRef[] = [];
	for (const attachment of attachments) {
		const next = await resolveAttachmentRef(attachment, options);
		if (next) resolved.push(next);
	}

	return resolved.length > 0 ? resolved : undefined;
}

async function resolveAttachmentRef(
	attachment: AttachmentRef,
	options: ResolveAttachmentsOptions,
): Promise<AttachmentRef | null> {
	const normalizedFilePath = normalizeFilePath(attachment.url);

	if (attachment.kind === 'file') {
		if (!normalizedFilePath) {
			log.warn('attachments.resolve.missing_file_path', {
				message: 'Attachment file path is missing or not absolute',
				trace: { projectId: options.projectId, runId: options.runId },
				data: { attachment },
			});
			return null;
		}

		if (!existsSync(normalizedFilePath)) {
			log.warn('attachments.resolve.file_missing', {
				message: 'Attachment file path does not exist',
				trace: { projectId: options.projectId, runId: options.runId },
				data: { path: normalizedFilePath },
			});
			return null;
		}

		return { ...attachment, url: normalizedFilePath };
	}

	if (!attachment.url) {
		log.warn('attachments.resolve.missing_url', {
			message: 'Attachment url is missing',
			trace: { projectId: options.projectId, runId: options.runId },
			data: { attachment },
		});
		return null;
	}

	if (normalizedFilePath) {
		if (!existsSync(normalizedFilePath)) {
			log.warn('attachments.resolve.url_path_missing', {
				message: 'Attachment url resolves to a missing file path',
				trace: { projectId: options.projectId, runId: options.runId },
				data: { path: normalizedFilePath },
			});
			return null;
		}

		return { ...attachment, kind: 'file', url: normalizedFilePath };
	}

	if (!isHttpUrl(attachment.url)) {
		log.warn('attachments.resolve.unsupported_url', {
			message: 'Attachment url is not http(s) or file path',
			trace: { projectId: options.projectId, runId: options.runId },
			data: { url: attachment.url },
		});
		return null;
	}

	const downloaded = await downloadUrlToFile(attachment, options);
	if (!downloaded) return null;

	return {
		kind: 'file',
		url: downloaded.path,
		filename: downloaded.filename ?? attachment.filename,
		contentType: downloaded.contentType ?? attachment.contentType,
		sizeBytes: downloaded.sizeBytes ?? attachment.sizeBytes,
		sha256: attachment.sha256,
	};
}

async function downloadUrlToFile(
	attachment: AttachmentRef,
	options: ResolveAttachmentsOptions,
): Promise<DownloadedAttachment | null> {
	let response: Awaited<ReturnType<typeof fetch>>;

	try {
		response = await fetch(attachment.url!);
	} catch (error) {
		log.warn('attachments.download.failed', {
			message: 'Failed to fetch attachment url',
			trace: { projectId: options.projectId, runId: options.runId },
			data: { url: attachment.url },
			err: { message: error instanceof Error ? error.message : String(error) },
		});
		return null;
	}

	if (!response.ok) {
		log.warn('attachments.download.bad_status', {
			message: 'Attachment download returned non-OK status',
			trace: { projectId: options.projectId, runId: options.runId },
			data: { url: attachment.url, status: response.status },
		});
		return null;
	}

	if (!response.body) {
		log.warn('attachments.download.no_body', {
			message: 'Attachment download response has no body',
			trace: { projectId: options.projectId, runId: options.runId },
			data: { url: attachment.url },
		});
		return null;
	}

	const contentType = response.headers.get('content-type')?.split(';')[0]?.trim() ?? undefined;
	const derivedName = deriveAttachmentName(attachment, response.headers.get('content-disposition'));
	const safeName = sanitizeFilename(derivedName ?? 'attachment');
	const ext = extname(safeName) || extensionFromContentType(contentType);

	const attachmentsDir = join(options.stateDir, MEDIA_SUBDIR, ATTACHMENTS_SUBDIR, options.runId);
	await mkdir(attachmentsDir, { recursive: true });

	const filePath = join(attachmentsDir, `${randomUUID()}${ext}`);
	await pipeline(Readable.fromWeb(response.body), createWriteStream(filePath));

	const stats = await stat(filePath);

	log.info('attachments.downloaded', {
		message: 'Attachment downloaded',
		trace: { projectId: options.projectId, runId: options.runId },
		data: { url: attachment.url, path: filePath, sizeBytes: stats.size },
	});

	const filename = safeName || derivedName || undefined;

	return {
		path: filePath,
		filename,
		contentType,
		sizeBytes: stats.size,
	};
}

function normalizeFilePath(value: string | undefined): string | null {
	if (!value) return null;
	if (value.startsWith('file://')) {
		try {
			return fileURLToPath(value);
		} catch {
			return null;
		}
	}
	return isAbsolute(value) ? value : null;
}

function isHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:';
	} catch {
		return false;
	}
}

function sanitizeFilename(value: string): string {
	const base = basename(value.trim()) || 'attachment';
	return base.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function deriveAttachmentName(
	attachment: AttachmentRef,
	contentDisposition: string | null,
): string | null {
	if (attachment.filename) return attachment.filename;
	if (contentDisposition) {
		const filename = parseContentDispositionFilename(contentDisposition);
		if (filename) return filename;
	}
	if (attachment.url) {
		try {
			const url = new URL(attachment.url);
			const pathBase = basename(url.pathname);
			if (pathBase) return pathBase;
		} catch {
			// ignore
		}
	}
	return null;
}

function parseContentDispositionFilename(value: string): string | null {
	const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
	if (utf8Match?.[1]) {
		try {
			return decodeURIComponent(utf8Match[1]);
		} catch {
			return utf8Match[1];
		}
	}

	const asciiMatch = value.match(/filename="?([^\";]+)"?/i);
	return asciiMatch?.[1] ?? null;
}

function extensionFromContentType(contentType: string | undefined): string {
	if (!contentType) return '';

	switch (contentType) {
		case 'image/png':
			return '.png';
		case 'image/jpeg':
		case 'image/jpg':
			return '.jpg';
		case 'image/gif':
			return '.gif';
		case 'image/webp':
			return '.webp';
		case 'image/svg+xml':
			return '.svg';
		case 'application/pdf':
			return '.pdf';
		case 'application/json':
			return '.json';
		case 'text/plain':
			return '.txt';
		default:
			return '';
	}
}

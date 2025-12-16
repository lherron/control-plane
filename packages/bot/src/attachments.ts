import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { paths } from '@rex/shared';
import type { Attachment, Collection } from 'discord.js';

/**
 * Download Discord attachments to local disk.
 */
export async function downloadAttachments(
	attachments: Collection<string, Attachment>,
): Promise<string[]> {
	if (attachments.size === 0) return [];

	const dir = paths.attachmentsDir();
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}

	const downloadedPaths: string[] = [];

	for (const attachment of attachments.values()) {
		try {
			const filename = `${Date.now()}-${attachment.name}`;
			const filepath = join(dir, filename);

			const response = await fetch(attachment.url);
			if (!response.ok || !response.body) {
				console.error(`[rex] Failed to download attachment: ${attachment.name}`);
				continue;
			}

			const writeStream = createWriteStream(filepath);
			// Convert web stream to node stream
			const nodeStream = Readable.fromWeb(response.body as import('stream/web').ReadableStream);
			await pipeline(nodeStream, writeStream);

			downloadedPaths.push(filepath);
			console.log(`[rex] Downloaded attachment: ${filepath}`);
		} catch (error) {
			console.error(`[rex] Error downloading attachment ${attachment.name}:`, error);
		}
	}

	return downloadedPaths;
}

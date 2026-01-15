export const DEFAULT_MAX_CHARS = 2000;
export const DEFAULT_CONSUL_PREFIX = 'cfg/dev/_global';
export const DEFAULT_CONSUL_CACHE_TTL_MS = 30000;

export const DEFAULT_MEDIA_MAX_BYTES = 25 * 1024 * 1024;
export const MEDIA_MIME_EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
	'video/mp4': 'mp4',
	'audio/mpeg': 'mp3',
	'audio/wav': 'wav',
	'application/pdf': 'pdf',
};

export function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing required env var: ${name}`);
	return value;
}

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { atomicWriteJson, ensureDir, readJsonOrNull } from '@lherron/agent-spaces';
import { dirname } from 'node:path';
import type { SpacesApiConfig } from '@lherron/spaces-shared';

interface StoredConfig {
	catalogDir?: string;
	spacesDir?: string;
	tempDir?: string;
	claudePath?: string;
	allowedOrigins?: string[];
}

export interface SpacesApiRuntimeConfig extends SpacesApiConfig {
	authToken: string;
	host: string;
	port: number;
}

const DEFAULT_CONFIG_PATH = join(homedir(), '.asp', 'config.json');

function expandTilde(value: string): string {
	if (value.startsWith('~/')) {
		return join(homedir(), value.slice(2));
	}
	return value;
}

function normalizePath(value: string): string {
	return resolve(expandTilde(value));
}

export function resolveConfigPath(): string {
	return normalizePath(process.env.ASP_CONFIG_PATH ?? DEFAULT_CONFIG_PATH);
}

export async function loadStoredConfig(configPath = resolveConfigPath()): Promise<StoredConfig> {
	const stored = await readJsonOrNull<StoredConfig>(configPath);
	return stored ?? {};
}

export async function writeStoredConfig(
	partial: StoredConfig,
	configPath = resolveConfigPath(),
): Promise<void> {
	await ensureDir(dirname(configPath));
	const existing = await loadStoredConfig(configPath);
	await atomicWriteJson(configPath, {
		...existing,
		...partial,
	});
}

export async function resolveRuntimeConfig(): Promise<SpacesApiRuntimeConfig> {
	const configPath = resolveConfigPath();
	const stored = await loadStoredConfig(configPath);

	const catalogDir = normalizePath(
		process.env.ASP_CATALOG_DIR ?? stored.catalogDir ?? join(homedir(), '.asp', 'catalog'),
	);
	const spacesDir = normalizePath(
		process.env.ASP_SPACES_DIR ?? stored.spacesDir ?? join(homedir(), '.asp', 'spaces'),
	);
	const tempDir = normalizePath(process.env.ASP_TEMP_DIR ?? stored.tempDir ?? '/tmp/asp');
	const claudePath = process.env.ASP_CLAUDE_PATH ?? stored.claudePath;

	const authToken = process.env.REX_TOKEN ?? 'dev';
	const host = process.env.SPACES_API_HOST ?? '127.0.0.1';
	const port = Number(process.env.SPACES_API_PORT ?? '7421');

	const allowedOrigins = (
		process.env.SPACES_API_ALLOWED_ORIGINS ??
		stored.allowedOrigins?.join(',') ??
		'http://localhost:5174,http://127.0.0.1:5174'
	)
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean);

	return {
		catalogDir,
		spacesDir,
		tempDir,
		claudePath,
		configPath,
		allowedOrigins,
		authToken,
		host,
		port,
	};
}

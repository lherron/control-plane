import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { ExtensionFactory, ToolDefinition } from '@mariozechner/pi-coding-agent';
import { build } from 'esbuild';
import { TranspilerCache } from './cache.js';

export interface TranspiledModule<T> {
	contentHash: string;
	code: string;
	module: T;
}

type LegacyToolFactory = (pi: unknown) => ToolDefinition | undefined;

const cache = new TranspilerCache();
const require = createRequire(import.meta.url);

function resolveFallbackNodePaths(): string[] {
	const paths = new Set<string>([join(process.cwd(), 'node_modules')]);
	try {
		const piAiPkg = require.resolve('@mariozechner/pi-ai/package.json');
		const piAiRoot = resolve(dirname(piAiPkg), '..', '..', 'node_modules');
		paths.add(piAiRoot);
	} catch {
		// Optional dependency; ignore if not present.
	}
	return [...paths];
}

function hashSource(source: string, resolveDir?: string): string {
	return createHash('sha256')
		.update(`${resolveDir ?? ''}\0${source}`)
		.digest('hex');
}

function toDataUrl(code: string): string {
	const base64 = Buffer.from(code, 'utf8').toString('base64');
	return `data:text/javascript;base64,${base64}`;
}

async function compileModule<T>(
	source: string,
	sourceLabel: string,
	resolveDir?: string,
): Promise<TranspiledModule<T>> {
	const contentHash = hashSource(source, resolveDir);
	const cached = await cache.getOrCompile<TranspiledModule<T>>(contentHash, async () => {
		const result = await build({
			stdin: {
				contents: source,
				resolveDir: resolveDir ?? process.cwd(),
				sourcefile: sourceLabel,
				loader: 'ts',
			},
			bundle: true,
			format: 'esm',
			platform: 'node',
			sourcemap: 'inline',
			target: 'es2022',
			nodePaths: resolveFallbackNodePaths(),
			write: false,
			logLevel: 'silent',
		});
		const outputFile = result.outputFiles?.[0];
		if (!outputFile) {
			throw new Error('Failed to compile module');
		}
		const code = outputFile.text;
		const module = (await import(toDataUrl(code))) as T;
		const compiled: TranspiledModule<T> = { contentHash, code, module };
		return compiled;
	});
	return cached;
}

export async function transpileExtensionFactory(
	source: string,
	sourceLabel = 'extension.ts',
	resolveDir?: string,
): Promise<TranspiledModule<ExtensionFactory>> {
	const compiled = await compileModule<ExtensionFactory>(source, sourceLabel, resolveDir);
	const factory = (compiled.module as { default?: ExtensionFactory }).default ?? compiled.module;
	if (typeof factory !== 'function') {
		throw new Error('Extension module must export a default ExtensionFactory function');
	}
	return { ...compiled, module: factory };
}

export async function transpileToolFactory(
	source: string,
	sourceLabel = 'tool.ts',
	resolveDir?: string,
): Promise<TranspiledModule<LegacyToolFactory>> {
	const compiled = await compileModule<LegacyToolFactory>(source, sourceLabel, resolveDir);
	const factory = (compiled.module as { default?: LegacyToolFactory }).default ?? compiled.module;
	if (typeof factory !== 'function') {
		throw new Error('Tool module must export a default tool factory function');
	}
	return { ...compiled, module: factory };
}

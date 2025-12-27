/**
 * TypeScript parsing and transpilation utilities
 */

import * as esbuild from 'esbuild';

export interface ValidationResult {
	valid: boolean;
	errors: string[];
}

export interface TranspileOptions {
	minify?: boolean;
	sourcemap?: boolean;
}

export interface TranspileResult {
	code: string;
	map?: string;
}

export interface JSDocMetadata {
	name?: string;
	description?: string;
	events?: string[];
	timeout?: number;
	isHook?: boolean;
	isTool?: boolean;
}

/**
 * Validate TypeScript source (basic syntax check via esbuild)
 */
export async function validateTypeScript(source: string): Promise<ValidationResult> {
	try {
		await esbuild.transform(source, {
			loader: 'ts',
			format: 'esm',
			target: 'node18',
		});
		return { valid: true, errors: [] };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { valid: false, errors: [message] };
	}
}

/**
 * Transpile TypeScript to JavaScript
 */
export async function transpileTypeScript(
	source: string,
	options: TranspileOptions = {},
): Promise<TranspileResult> {
	const result = await esbuild.transform(source, {
		loader: 'ts',
		format: 'esm',
		target: 'node18',
		minify: options.minify ?? false,
		sourcemap: options.sourcemap ? 'inline' : false,
	});

	return {
		code: result.code,
		map: result.map || undefined,
	};
}

/**
 * Extract JSDoc metadata from TypeScript source
 */
export function extractJSDocMetadata(source: string): JSDocMetadata {
	const metadata: JSDocMetadata = {};

	// Look for @hook tag
	if (/@hook\b/.test(source)) {
		metadata.isHook = true;
	}

	// Look for @tool tag
	if (/@tool\b/.test(source)) {
		metadata.isTool = true;
	}

	// Extract @name
	const nameMatch = source.match(/@name\s+(\S+)/);
	if (nameMatch) {
		metadata.name = nameMatch[1];
	}

	// Extract @description
	const descMatch = source.match(/@description\s+(.+?)(?=\n\s*\*\s*@|\n\s*\*\/)/s);
	if (descMatch) {
		metadata.description = descMatch[1].replace(/\n\s*\*\s*/g, ' ').trim();
	}

	// Extract @events
	const eventsMatch = source.match(/@events?\s+(.+?)(?=\n\s*\*\s*@|\n\s*\*\/)/);
	if (eventsMatch) {
		metadata.events = eventsMatch[1]
			.split(/[,\s]+/)
			.map((e) => e.trim())
			.filter(Boolean);
	}

	// Extract @timeout
	const timeoutMatch = source.match(/@timeout\s+(\d+)/);
	if (timeoutMatch) {
		metadata.timeout = parseInt(timeoutMatch[1], 10);
	}

	return metadata;
}

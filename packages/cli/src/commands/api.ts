import { promises as fs } from 'node:fs';
import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';

/**
 * Valid HTTP methods for API requests
 */
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Validate that a string is a valid HTTP method
 * @param method - The method to validate
 * @returns True if valid, false otherwise
 */
function isValidHttpMethod(method: string): method is HttpMethod {
	const validMethods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
	return validMethods.includes(method.toUpperCase() as HttpMethod);
}

/**
 * Normalize a path to ensure it starts with a leading slash
 * @param path - The path to normalize
 * @returns Normalized path with leading slash
 */
function normalizePath(path: string): string {
	if (!path.startsWith('/')) {
		return `/${path}`;
	}
	return path;
}

/**
 * Parse data option - handles inline JSON or @file syntax
 * @param data - The data option value (JSON string or @file)
 * @returns Parsed JSON object or undefined
 */
async function parseDataOption(data: string | undefined): Promise<unknown> {
	if (!data) {
		return undefined;
	}

	// Check if it's a file reference (@file)
	if (data.startsWith('@')) {
		const filePath = data.slice(1); // Remove @ prefix
		try {
			const fileContent = await fs.readFile(filePath, 'utf-8');
			return JSON.parse(fileContent);
		} catch (error: unknown) {
			if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
				throw new Error(`File not found: ${filePath}`);
			}
			throw new Error(
				`Failed to read or parse file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	// Parse inline JSON
	try {
		return JSON.parse(data);
	} catch (error: unknown) {
		throw new Error(
			`Failed to parse JSON data: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * Creates the api command group with all subcommands
 */
export function createApiCommand(): Command {
	const api = new Command('api');
	api.description('API escape hatch for direct requests');

	// ateam api request <method> <path>
	api
		.command('request')
		.description('Make a generic API request')
		.argument('<method>', 'HTTP method (GET, POST, PUT, PATCH, DELETE)')
		.argument('<path>', 'API path (e.g., /admin/status or admin/status)')
		.option('--data <json>', 'Request body as JSON string or @file')
		.action(async function (
			this: Command,
			method: string,
			path: string,
			options: { data?: string },
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Validate HTTP method
				const upperMethod = method.toUpperCase();
				if (!isValidHttpMethod(upperMethod)) {
					throw new Error(
						`Invalid HTTP method: ${method}. Must be one of: GET, POST, PUT, PATCH, DELETE`,
					);
				}

				// Normalize path
				const normalizedPath = normalizePath(path);

				// Parse data option (if provided)
				const body = await parseDataOption(options.data);

				// Make API request
				const response = await fetchJson<unknown>(normalizedPath, {
					method: upperMethod,
					body,
					globalOpts,
				});

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(response, format as 'json' | 'jsonl' | 'text' | 'table');
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error making API request: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return api;
}

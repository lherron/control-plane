import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface CliContext {
	projectId?: string;
	savedAt?: number;
}

const CONTEXT_DIR = path.join(os.homedir(), '.ateam');
const CONTEXT_FILE = path.join(CONTEXT_DIR, 'context.json');

/**
 * Load the CLI context from ~/.ateam/context.json
 * @returns The loaded context or null if the file doesn't exist or is invalid
 */
export async function loadContext(): Promise<CliContext | null> {
	try {
		const content = await fs.readFile(CONTEXT_FILE, 'utf-8');
		const context = JSON.parse(content);

		// Validate that the parsed content is an object
		if (typeof context !== 'object' || context === null) {
			return null;
		}

		return context as CliContext;
	} catch (error: unknown) {
		// Return null if file doesn't exist or any other error occurs
		if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
			return null;
		}

		// Log other errors but still return null for graceful handling
		console.error(
			`Error loading context: ${error instanceof Error ? error.message : String(error)}`,
		);
		return null;
	}
}

/**
 * Save the CLI context to ~/.ateam/context.json
 * Creates the directory if it doesn't exist
 * @param ctx - The context to save
 */
export async function saveContext(ctx: CliContext): Promise<void> {
	try {
		// Create the directory if it doesn't exist
		await fs.mkdir(CONTEXT_DIR, { recursive: true });

		// Write the context file
		const content = JSON.stringify(ctx, null, 2);
		await fs.writeFile(CONTEXT_FILE, content, 'utf-8');
	} catch (error: unknown) {
		throw new Error(
			`Failed to save context: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * Clear the CLI context by deleting the context file
 * Does not throw an error if the file doesn't exist
 */
export async function clearContext(): Promise<void> {
	try {
		await fs.unlink(CONTEXT_FILE);
	} catch (error: unknown) {
		// Ignore error if file doesn't exist
		if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
			throw new Error(
				`Failed to clear context: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
}

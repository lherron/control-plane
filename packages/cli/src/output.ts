/**
 * Output formatting utilities for CLI commands
 * Supports multiple output formats: json, jsonl, text, and table
 */

export type OutputFormat = 'json' | 'jsonl' | 'text' | 'table';
export type OutputView = 'summary' | 'full';

/**
 * Format data for CLI output in the specified format
 *
 * @param data - The data to format (can be any type)
 * @param format - The output format (default: 'json')
 * @param view - Optional view mode for future filtering (currently unused)
 * @returns Formatted string ready for output
 *
 * @example
 * // JSON format (pretty-printed)
 * formatOutput({ id: 1, name: 'test' }, 'json')
 * // => '{\n  "id": 1,\n  "name": "test"\n}'
 *
 * @example
 * // JSONL format (compact, one per line)
 * formatOutput([{ id: 1 }, { id: 2 }], 'jsonl')
 * // => '{"id":1}\n{"id":2}'
 *
 * @example
 * // Text format
 * formatOutput('hello world', 'text')
 * // => 'hello world'
 */
export function formatOutput(
	data: unknown,
	format: OutputFormat = 'json',
	view?: OutputView,
): string {
	switch (format) {
		case 'json':
			return formatJson(data);

		case 'jsonl':
			return formatJsonl(data);

		case 'text':
			return formatText(data);

		case 'table':
			// Placeholder: table formatting to be implemented later
			// For now, fall back to JSON formatting
			return formatJson(data);

		default: {
			// Exhaustive check - TypeScript should catch this
			const exhaustiveCheck: never = format;
			throw new Error(`Unsupported format: ${exhaustiveCheck}`);
		}
	}
}

/**
 * Format data as pretty-printed JSON with 2-space indentation
 */
function formatJson(data: unknown): string {
	return JSON.stringify(data, null, 2);
}

/**
 * Format data as newline-delimited JSON (JSONL)
 * - Arrays: one JSON object per line
 * - Single objects: one line
 * - Other types: one line
 */
function formatJsonl(data: unknown): string {
	if (Array.isArray(data)) {
		// For arrays, output one compact JSON object per line
		return data.map((item) => JSON.stringify(item)).join('\n');
	}
	// For single objects or primitives, output as one compact line
	return JSON.stringify(data);
}

/**
 * Format data as human-readable text
 * - Strings: returned as-is
 * - Arrays: joined with newlines
 * - Objects: converted to JSON string
 * - Other types: converted to string
 */
function formatText(data: unknown): string {
	if (typeof data === 'string') {
		return data;
	}

	if (Array.isArray(data)) {
		// Join array elements with newlines
		return data
			.map((item) => {
				if (typeof item === 'string') {
					return item;
				}
				return JSON.stringify(item);
			})
			.join('\n');
	}

	if (typeof data === 'object' && data !== null) {
		// Convert objects to JSON string
		return JSON.stringify(data);
	}

	// For primitives (numbers, booleans, null, undefined), convert to string
	return String(data);
}

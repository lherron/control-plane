import { describe, expect, it } from 'bun:test';
import { normalizeToolOutput } from './asp-client-backend.js';

describe('normalizeToolOutput', () => {
	it('wraps string output in text block', () => {
		const result = normalizeToolOutput('hello world');
		expect(result).toEqual([{ type: 'text', text: 'hello world' }]);
	});

	it('passes through content block array directly', () => {
		const input = [{ type: 'text', text: 'hello' }];
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'text', text: 'hello' }]);
	});

	it('passes through multiple content blocks', () => {
		const input = [
			{ type: 'text', text: 'first' },
			{ type: 'text', text: 'second' },
		];
		const result = normalizeToolOutput(input);
		expect(result).toEqual([
			{ type: 'text', text: 'first' },
			{ type: 'text', text: 'second' },
		]);
	});

	it('extracts content from object with .content property', () => {
		const input = {
			content: [{ type: 'text', text: 'extracted' }],
		};
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'text', text: 'extracted' }]);
	});

	it('handles image content blocks', () => {
		const input = [{ type: 'image', data: 'base64data', mimeType: 'image/png' }];
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'image', data: 'base64data', mimeType: 'image/png' }]);
	});

	it('handles media_ref content blocks', () => {
		const input = [{ type: 'media_ref', url: 'https://example.com/image.png' }];
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'media_ref', url: 'https://example.com/image.png' }]);
	});

	it('JSON stringifies unknown objects', () => {
		const input = { foo: 'bar', count: 42 };
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'text', text: '{"foo":"bar","count":42}' }]);
	});

	it('JSON stringifies arrays of non-content-blocks', () => {
		const input = [{ foo: 'bar' }, { baz: 'qux' }];
		const result = normalizeToolOutput(input);
		expect(result).toEqual([{ type: 'text', text: '[{"foo":"bar"},{"baz":"qux"}]' }]);
	});

	it('handles null output', () => {
		const result = normalizeToolOutput(null);
		expect(result).toEqual([{ type: 'text', text: '' }]);
	});

	it('handles undefined output', () => {
		const result = normalizeToolOutput(undefined);
		expect(result).toEqual([{ type: 'text', text: '' }]);
	});

	it('handles empty array (fallback to JSON)', () => {
		const result = normalizeToolOutput([]);
		expect(result).toEqual([{ type: 'text', text: '[]' }]);
	});

	// This is the key bug fix test - previously this would have been double-stringified
	it('does not double-stringify content block arrays', () => {
		const input = [{ type: 'text', text: '{"key": "value"}' }];
		const result = normalizeToolOutput(input);
		// Should pass through, not stringify to '[{"type":"text","text":"{\\"key\\": \\"value\\"}"}]'
		expect(result).toEqual([{ type: 'text', text: '{"key": "value"}' }]);
	});
});

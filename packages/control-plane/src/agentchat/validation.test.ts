import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
	MAX_MESSAGE_CONTENT_BYTES,
	MAX_TTL_SECONDS,
	MIN_TTL_SECONDS,
	canonicalizePath,
	getByteLength,
	hasPathTraversal,
	isAbsolutePath,
	validateClaimPath,
	validateClaimScope,
	validateMemberId,
	validateMessageContent,
	validateTtl,
} from './validation.js';

describe('agentchat/validation', () => {
	describe('validateMessageContent', () => {
		it('should accept valid content', () => {
			assert.strictEqual(validateMessageContent('Hello world'), undefined);
			assert.strictEqual(validateMessageContent('A'), undefined);
			assert.strictEqual(validateMessageContent('Message with\nnewlines'), undefined);
			assert.strictEqual(validateMessageContent('Unicode: 你好世界 🎉'), undefined);
		});

		it('should reject non-string content', () => {
			assert.ok(validateMessageContent(null)?.includes('must be a string'));
			assert.ok(validateMessageContent(undefined)?.includes('must be a string'));
			assert.ok(validateMessageContent(123)?.includes('must be a string'));
			assert.ok(validateMessageContent({})?.includes('must be a string'));
			assert.ok(validateMessageContent([])?.includes('must be a string'));
		});

		it('should reject empty content', () => {
			assert.ok(validateMessageContent('')?.includes('cannot be empty'));
		});

		it('should reject whitespace-only content', () => {
			assert.ok(validateMessageContent('   ')?.includes('only whitespace'));
			assert.ok(validateMessageContent('\t\n')?.includes('only whitespace'));
		});

		it('should reject content exceeding max size', () => {
			const largeContent = 'x'.repeat(MAX_MESSAGE_CONTENT_BYTES + 1);
			const error = validateMessageContent(largeContent);
			assert.ok(error?.includes('exceeds maximum size'));
		});

		it('should accept content at max size', () => {
			const maxContent = 'x'.repeat(MAX_MESSAGE_CONTENT_BYTES);
			assert.strictEqual(validateMessageContent(maxContent), undefined);
		});

		it('should account for multi-byte characters in size check', () => {
			// Each emoji is 4 bytes in UTF-8
			const emojis = '🎉'.repeat(MAX_MESSAGE_CONTENT_BYTES / 4);
			assert.strictEqual(validateMessageContent(emojis), undefined);

			const tooManyEmojis = '🎉'.repeat(MAX_MESSAGE_CONTENT_BYTES / 4 + 1);
			const error = validateMessageContent(tooManyEmojis);
			assert.ok(error?.includes('exceeds maximum size'));
		});
	});

	describe('getByteLength', () => {
		it('should return correct byte length for ASCII', () => {
			assert.strictEqual(getByteLength('hello'), 5);
			assert.strictEqual(getByteLength(''), 0);
		});

		it('should return correct byte length for multi-byte characters', () => {
			// Chinese characters are typically 3 bytes each in UTF-8
			assert.strictEqual(getByteLength('你'), 3);
			assert.strictEqual(getByteLength('你好'), 6);

			// Emojis are typically 4 bytes each in UTF-8
			assert.strictEqual(getByteLength('🎉'), 4);
		});
	});

	describe('validateClaimPath', () => {
		it('should accept valid relative paths', () => {
			assert.strictEqual(validateClaimPath('src/utils.ts'), undefined);
			assert.strictEqual(validateClaimPath('file.txt'), undefined);
			assert.strictEqual(validateClaimPath('path/to/file'), undefined);
			assert.strictEqual(validateClaimPath('src'), undefined);
		});

		it('should reject non-string paths', () => {
			assert.ok(validateClaimPath(null)?.includes('must be a string'));
			assert.ok(validateClaimPath(123)?.includes('must be a string'));
		});

		it('should reject empty paths', () => {
			assert.ok(validateClaimPath('')?.includes('cannot be empty'));
			assert.ok(validateClaimPath('   ')?.includes('cannot be empty'));
		});

		it('should reject absolute Unix paths', () => {
			assert.ok(validateClaimPath('/etc/passwd')?.includes('Absolute paths'));
			assert.ok(validateClaimPath('/home/user')?.includes('Absolute paths'));
		});

		it('should reject absolute Windows paths', () => {
			assert.ok(validateClaimPath('C:/Users')?.includes('Absolute paths'));
			assert.ok(validateClaimPath('D:\\Documents')?.includes('Absolute paths'));
		});

		it('should reject UNC paths', () => {
			assert.ok(validateClaimPath('//server/share')?.includes('Absolute paths'));
		});

		it('should reject path traversal', () => {
			assert.ok(validateClaimPath('../etc/passwd')?.includes('traversal'));
			assert.ok(validateClaimPath('path/../secret')?.includes('traversal'));
			assert.ok(validateClaimPath('..\\windows')?.includes('traversal'));
		});

		it('should reject dangerous characters', () => {
			assert.ok(validateClaimPath('file<name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file>name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file:name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file"name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file|name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file?name')?.includes('invalid character'));
			assert.ok(validateClaimPath('file*name')?.includes('invalid character'));
		});
	});

	describe('isAbsolutePath', () => {
		it('should detect Unix absolute paths', () => {
			assert.strictEqual(isAbsolutePath('/'), true);
			assert.strictEqual(isAbsolutePath('/etc'), true);
			assert.strictEqual(isAbsolutePath('/home/user'), true);
		});

		it('should detect Windows absolute paths', () => {
			assert.strictEqual(isAbsolutePath('C:'), true);
			assert.strictEqual(isAbsolutePath('C:/'), true);
			assert.strictEqual(isAbsolutePath('D:\\'), true);
			assert.strictEqual(isAbsolutePath('c:/users'), true);
		});

		it('should detect UNC paths', () => {
			assert.strictEqual(isAbsolutePath('//server'), true);
			assert.strictEqual(isAbsolutePath('//server/share'), true);
		});

		it('should not flag relative paths', () => {
			assert.strictEqual(isAbsolutePath('relative'), false);
			assert.strictEqual(isAbsolutePath('path/to/file'), false);
			assert.strictEqual(isAbsolutePath('./relative'), false);
		});
	});

	describe('hasPathTraversal', () => {
		it('should detect parent traversal', () => {
			assert.strictEqual(hasPathTraversal('..'), true);
			assert.strictEqual(hasPathTraversal('../etc'), true);
			assert.strictEqual(hasPathTraversal('path/../other'), true);
			assert.strictEqual(hasPathTraversal('path/to/../../secret'), true);
		});

		it('should not flag similar but safe patterns', () => {
			assert.strictEqual(hasPathTraversal('path/to/file'), false);
			assert.strictEqual(hasPathTraversal('...'), true); // Contains ..
			assert.strictEqual(hasPathTraversal('a..b'), true); // Contains ..
		});
	});

	describe('canonicalizePath', () => {
		it('should normalize separators', () => {
			assert.strictEqual(canonicalizePath('path\\to\\file'), 'path/to/file');
			assert.strictEqual(canonicalizePath('path/to/file'), 'path/to/file');
		});

		it('should collapse multiple slashes', () => {
			assert.strictEqual(canonicalizePath('path//to///file'), 'path/to/file');
		});

		it('should remove leading and trailing slashes', () => {
			assert.strictEqual(canonicalizePath('/path/to/file/'), 'path/to/file');
			assert.strictEqual(canonicalizePath('/leading'), 'leading');
			assert.strictEqual(canonicalizePath('trailing/'), 'trailing');
		});
	});

	describe('validateMemberId', () => {
		it('should accept valid member IDs', () => {
			assert.strictEqual(validateMemberId('member-123'), undefined);
			assert.strictEqual(validateMemberId('rm-coord-001'), undefined);
			assert.strictEqual(validateMemberId('abc_123-def'), undefined);
			assert.strictEqual(validateMemberId('ABC'), undefined);
		});

		it('should reject non-string IDs', () => {
			assert.ok(validateMemberId(null)?.includes('must be a string'));
			assert.ok(validateMemberId(123)?.includes('must be a string'));
		});

		it('should reject empty IDs', () => {
			assert.ok(validateMemberId('')?.includes('cannot be empty'));
			assert.ok(validateMemberId('   ')?.includes('cannot be empty'));
		});

		it('should reject IDs with invalid characters', () => {
			assert.ok(validateMemberId('member@123')?.includes('invalid characters'));
			assert.ok(validateMemberId('member 123')?.includes('invalid characters'));
			assert.ok(validateMemberId('member/123')?.includes('invalid characters'));
		});
	});

	describe('validateClaimScope', () => {
		it('should accept valid scopes', () => {
			assert.strictEqual(validateClaimScope('file'), undefined);
			assert.strictEqual(validateClaimScope('directory'), undefined);
		});

		it('should reject invalid scopes', () => {
			assert.ok(validateClaimScope('folder')?.includes('must be one of'));
			assert.ok(validateClaimScope('FILE')?.includes('must be one of'));
			assert.ok(validateClaimScope('')?.includes('must be one of'));
		});

		it('should reject non-string scopes', () => {
			assert.ok(validateClaimScope(null)?.includes('must be a string'));
			assert.ok(validateClaimScope(123)?.includes('must be a string'));
		});
	});

	describe('validateTtl', () => {
		it('should accept undefined/null TTL', () => {
			assert.strictEqual(validateTtl(undefined), undefined);
			assert.strictEqual(validateTtl(null), undefined);
		});

		it('should accept valid TTL values', () => {
			assert.strictEqual(validateTtl(MIN_TTL_SECONDS), undefined);
			assert.strictEqual(validateTtl(60), undefined);
			assert.strictEqual(validateTtl(3600), undefined);
			assert.strictEqual(validateTtl(MAX_TTL_SECONDS), undefined);
		});

		it('should reject non-number TTL', () => {
			assert.ok(validateTtl('60')?.includes('must be a number'));
			assert.ok(validateTtl({})?.includes('must be a number'));
		});

		it('should reject non-finite TTL', () => {
			assert.ok(validateTtl(Number.POSITIVE_INFINITY)?.includes('must be a finite'));
			assert.ok(validateTtl(Number.NaN)?.includes('must be a finite'));
		});

		it('should reject non-integer TTL', () => {
			assert.ok(validateTtl(1.5)?.includes('must be an integer'));
		});

		it('should reject TTL below minimum', () => {
			assert.ok(validateTtl(0)?.includes('at least'));
			assert.ok(validateTtl(-1)?.includes('at least'));
		});

		it('should reject TTL above maximum', () => {
			assert.ok(validateTtl(MAX_TTL_SECONDS + 1)?.includes('cannot exceed'));
		});
	});
});

import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
	buildAgentTarget,
	canonicalProjectChannel,
	isValidChannelName,
	parseAgentTarget,
} from './channel.js';

describe('agentchat/channel', () => {
	describe('canonicalProjectChannel', () => {
		it('should return unchanged for valid characters', () => {
			assert.strictEqual(canonicalProjectChannel('my-project'), 'my-project');
			assert.strictEqual(canonicalProjectChannel('my_project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('my.project'), 'my.project');
			assert.strictEqual(canonicalProjectChannel('myProject123'), 'myProject123');
			assert.strictEqual(canonicalProjectChannel('MY-PROJECT'), 'MY-PROJECT');
		});

		it('should replace spaces with underscores', () => {
			assert.strictEqual(canonicalProjectChannel('my project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('my  project'), 'my__project');
		});

		it('should replace slashes with underscores', () => {
			assert.strictEqual(canonicalProjectChannel('my/project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('path/to/project'), 'path_to_project');
		});

		it('should replace special characters with underscores', () => {
			assert.strictEqual(canonicalProjectChannel('my:project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('my@project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('my#project'), 'my_project');
			assert.strictEqual(canonicalProjectChannel('my$project'), 'my_project');
		});

		it('should handle multiple special characters', () => {
			assert.strictEqual(canonicalProjectChannel('my:project@123'), 'my_project_123');
			assert.strictEqual(canonicalProjectChannel('a/b:c@d'), 'a_b_c_d');
		});

		it('should throw for empty string', () => {
			assert.throws(() => canonicalProjectChannel(''), /projectId cannot be empty/);
		});

		it('should be deterministic', () => {
			const input = 'test/project:with@special#chars';
			const result1 = canonicalProjectChannel(input);
			const result2 = canonicalProjectChannel(input);
			assert.strictEqual(result1, result2);
		});
	});

	describe('isValidChannelName', () => {
		it('should return true for valid channel names', () => {
			assert.strictEqual(isValidChannelName('my-project'), true);
			assert.strictEqual(isValidChannelName('my_project'), true);
			assert.strictEqual(isValidChannelName('my.project'), true);
			assert.strictEqual(isValidChannelName('myProject123'), true);
			assert.strictEqual(isValidChannelName('a'), true);
		});

		it('should return false for invalid channel names', () => {
			assert.strictEqual(isValidChannelName('my project'), false);
			assert.strictEqual(isValidChannelName('my/project'), false);
			assert.strictEqual(isValidChannelName('my:project'), false);
			assert.strictEqual(isValidChannelName('my@project'), false);
		});

		it('should return false for empty string', () => {
			assert.strictEqual(isValidChannelName(''), false);
		});
	});

	describe('buildAgentTarget', () => {
		it('should build target from projectId and memberId', () => {
			assert.strictEqual(buildAgentTarget('proj1', 'member1'), 'proj1/member1');
			assert.strictEqual(buildAgentTarget('my-project', 'rm-coord-001'), 'my-project/rm-coord-001');
		});
	});

	describe('parseAgentTarget', () => {
		it('should parse valid target strings', () => {
			const result = parseAgentTarget('proj1/member1');
			assert.deepStrictEqual(result, { projectId: 'proj1', memberId: 'member1' });
		});

		it('should handle targets with multiple slashes (uses first slash)', () => {
			const result = parseAgentTarget('proj1/member1/extra');
			assert.deepStrictEqual(result, { projectId: 'proj1', memberId: 'member1/extra' });
		});

		it('should return null for invalid targets', () => {
			assert.strictEqual(parseAgentTarget('no-slash'), null);
			assert.strictEqual(parseAgentTarget('/member'), null);
			assert.strictEqual(parseAgentTarget('project/'), null);
		});
	});
});

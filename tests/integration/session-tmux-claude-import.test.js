import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TmuxClaudeBackend } from '@rex/session-tmux-claude';

test('session-tmux-claude exports TmuxClaudeBackend', () => {
	assert.equal(typeof TmuxClaudeBackend, 'function');
});

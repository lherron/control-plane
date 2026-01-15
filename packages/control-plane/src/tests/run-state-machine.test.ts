import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { transitionRunStatus } from '../run-state-machine.js';

describe('run state machine transitions', () => {
	test('allows core lifecycle transitions', () => {
		assert.equal(transitionRunStatus('queued', 'injecting').allowed, true);
		assert.equal(transitionRunStatus('injecting', 'running').allowed, true);
		assert.equal(transitionRunStatus('running', 'completed').allowed, true);
	});

	test('allows queued and launched runs to start directly', () => {
		assert.equal(transitionRunStatus('queued', 'running').allowed, true);
		assert.equal(transitionRunStatus('launched', 'running').allowed, true);
	});

	test('allows permission round trips', () => {
		assert.equal(transitionRunStatus('running', 'awaiting_permission').allowed, true);
		assert.equal(transitionRunStatus('awaiting_permission', 'running').allowed, true);
	});

	test('allows cancellation from non-terminal states', () => {
		assert.equal(transitionRunStatus('queued', 'cancelled').allowed, true);
		assert.equal(transitionRunStatus('injecting', 'cancelled').allowed, true);
		assert.equal(transitionRunStatus('running', 'cancelled').allowed, true);
		assert.equal(transitionRunStatus('awaiting_permission', 'cancelled').allowed, true);
	});

	test('blocks invalid transitions', () => {
		assert.equal(transitionRunStatus('running', 'injecting').allowed, false);
		assert.equal(transitionRunStatus('queued', 'completed').allowed, false);
	});

	test('terminal states are absorbing', () => {
		assert.equal(transitionRunStatus('completed', 'running').allowed, false);
		assert.equal(transitionRunStatus('failed', 'running').allowed, false);
		assert.equal(transitionRunStatus('cancelled', 'running').allowed, false);
	});
});

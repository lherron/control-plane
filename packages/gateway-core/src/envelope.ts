import { randomUUID } from 'node:crypto';
import type { Envelope } from '@lherron/shared';

export function makeEnvelope<T extends object>(
	type: string,
	payload: T,
	trace?: Envelope['trace'],
): Envelope<T> {
	return {
		v: 1,
		id: randomUUID(),
		ts: Date.now(),
		type,
		trace,
		payload,
	};
}

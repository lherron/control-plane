import { randomUUID } from 'node:crypto';
import type { JobEvent, JobStatus } from '@lherron/spaces-shared';

export type JobRunner<T> = (emit: (event: Omit<JobEvent, 'id'>) => void) => Promise<T>;

interface JobRecord extends JobStatus {
	events: JobEvent[];
	listeners: Set<(event: JobEvent) => void>;
}

export class JobManager {
	private jobs = new Map<string, JobRecord>();

	create<T>(runner: JobRunner<T>): string {
		const id = randomUUID();
		const record: JobRecord = {
			id,
			status: 'queued',
			events: [],
			listeners: new Set(),
		};
		this.jobs.set(id, record);

		void this.runJob(id, runner);
		return id;
	}

	get(id: string): JobStatus | undefined {
		const job = this.jobs.get(id);
		if (!job) return undefined;
		const { events: _events, listeners: _listeners, ...status } = job;
		return status;
	}

	getEvents(id: string): JobEvent[] {
		return this.jobs.get(id)?.events ?? [];
	}

	subscribe(id: string, listener: (event: JobEvent) => void): () => void {
		const job = this.jobs.get(id);
		if (!job) {
			return () => {};
		}
		job.listeners.add(listener);
		return () => job.listeners.delete(listener);
	}

	private async runJob<T>(id: string, runner: JobRunner<T>): Promise<void> {
		const job = this.jobs.get(id);
		if (!job) return;
		job.status = 'running';
		job.startedAt = Date.now();
		this.emit(job, {
			timestamp: Date.now(),
			level: 'info',
			message: 'Job started',
		});
		try {
			const result = await runner((event) => this.emit(job, event));
			job.status = 'completed';
			job.result = result;
			job.completedAt = Date.now();
			this.emit(job, {
				timestamp: Date.now(),
				level: 'info',
				message: 'Job completed',
			});
		} catch (error) {
			job.status = 'failed';
			job.error = error instanceof Error ? error.message : String(error);
			job.completedAt = Date.now();
			this.emit(job, {
				timestamp: Date.now(),
				level: 'error',
				message: job.error,
			});
		}
	}

	private emit(job: JobRecord, event: Omit<JobEvent, 'id'>): void {
		const enriched: JobEvent = {
			id: job.id,
			...event,
		};
		job.events.push(enriched);
		for (const listener of job.listeners) {
			listener(enriched);
		}
	}
}

import {
	type BlasterStatus,
	type MasterConfig,
	type MasterDecision,
	type NormalizedInput,
	type ProjectId,
	type RunId,
	createLogger,
} from '@lherron/shared';
import { MasterSession } from '@lherron/sidecar';
import type { ProjectInfo } from '@lherron/sidecar';
import type { CancelResult } from '@lherron/sidecar';
import type { PreferenceValue, StoredPreference } from '@lherron/sidecar';

const log = createLogger({ component: 'control-plane' });

export interface MasterRouterConfig {
	stateDir?: string;
}

export interface MasterRouterDeps {
	getProjectCwd: (projectId: ProjectId) => string | undefined;
	getMasterConfig?: (projectId: ProjectId) => MasterConfig | undefined;
	getBlasterStatus?: (projectId: ProjectId) => Promise<BlasterStatus>;
	getProjectInfo?: (projectId: ProjectId) => Promise<ProjectInfo>;
	cancelRun?: (projectId: ProjectId, runId?: RunId) => Promise<CancelResult>;
	getPreference?: (projectId: ProjectId, key: string) => Promise<StoredPreference | null>;
	setPreference?: (projectId: ProjectId, key: string, value: PreferenceValue) => Promise<void>;
	listPreferences?: (projectId: ProjectId) => Promise<StoredPreference[]>;
}

export class MasterRouter {
	private readonly sessions = new Map<ProjectId, MasterSession>();

	constructor(
		private readonly config: MasterRouterConfig,
		private readonly deps: MasterRouterDeps,
	) {}

	async decide(input: NormalizedInput): Promise<MasterDecision> {
		const session = this.getSession(input.projectId);
		return session.decide(input);
	}

	async reset(projectId: ProjectId): Promise<void> {
		const session = this.sessions.get(projectId);
		if (session) {
			await session.reset();
		}
	}

	async restart(projectId: ProjectId): Promise<void> {
		const session = this.sessions.get(projectId);
		if (session) {
			await session.restart();
		}
	}

	async stopAll(): Promise<void> {
		const sessions = [...this.sessions.values()];
		await Promise.all(sessions.map((session) => session.stop()));
		this.sessions.clear();
	}

	private getSession(projectId: ProjectId): MasterSession {
		const existing = this.sessions.get(projectId);
		if (existing) return existing;

		const cwd = this.deps.getProjectCwd(projectId);
		if (!cwd) {
			log.warn('master.no_cwd', {
				message: 'No cwd found for project, cannot start Master session',
				trace: { projectId },
			});
			throw new Error('No project cwd available for Master session.');
		}

		const masterConfig = this.deps.getMasterConfig?.(projectId);
		const getBlasterStatus = this.deps.getBlasterStatus;
		const getProjectInfo = this.deps.getProjectInfo;
		const cancelRun = this.deps.cancelRun;
		const getPreference = this.deps.getPreference;
		const setPreference = this.deps.setPreference;
		const listPreferences = this.deps.listPreferences;
		const session = new MasterSession({
			projectId,
			cwd,
			stateDir: this.config.stateDir,
			master: masterConfig,
			getBlasterStatus: getBlasterStatus
				? () => getBlasterStatus(projectId)
				: undefined,
			getProjectInfo: getProjectInfo
				? () => getProjectInfo(projectId)
				: undefined,
			cancelRun: cancelRun
				? (runId) => cancelRun(projectId, runId)
				: undefined,
			getPreference: getPreference
				? (key) => getPreference(projectId, key)
				: undefined,
			setPreference: setPreference
				? (key, value) => setPreference(projectId, key, value)
				: undefined,
			listPreferences: listPreferences
				? () => listPreferences(projectId)
				: undefined,
		});

		this.sessions.set(projectId, session);
		return session;
	}
}

import { randomUUID } from 'node:crypto';
import { validateTarget } from '@lherron/agent-spaces/core';
import type { ProjectId, RunId } from '@lherron/shared';
import type { Response, Router } from 'express';
import { z } from 'zod';
import { getDefaultRalphConfig } from '../ralph/defaults.js';
import { RalphConfigSchema, RalphRunStateSchema } from '../ralph/schemas.js';
import type { RalphMode, RalphRunStatus } from '../repository-interfaces.js';
import { RalphConfigRevisionConflictError } from '../repository-interfaces.js';
import type { AdminRouterDeps } from './shared.js';
import { handleValidationError, log } from './shared.js';

type PreflightCheck = {
	id: string;
	label: string;
	status: 'pass' | 'fail' | 'warn';
	message?: string;
	fix?: { action: string; endpoint?: string; body?: Record<string, unknown> };
};

type PreflightResult = {
	ready: boolean;
	checks: PreflightCheck[];
};

const KickoffSchema = z.object({
	specSlug: z.string().min(1),
	mode: z.enum(['auto', 'plan', 'build']).default('auto'),
	startStep: z.enum(['plan', 'build']).optional(),
});

function parseIfMatchRev(header: unknown): number | undefined {
	if (typeof header !== 'string') return undefined;
	// Accept bare numbers or quoted ETags.
	const raw = header.trim().replace(/^"|"$/g, '');
	const num = Number.parseInt(raw, 10);
	return Number.isNaN(num) ? undefined : num;
}

export function registerAdminRalphRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects/:projectId/ralph/config', (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		if (!deps.ralphConfigs) return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });

		let record = deps.ralphConfigs.getConfig(projectId);
		if (!record) {
			record = deps.ralphConfigs.resetToDefault({
				projectId,
				defaultConfig: getDefaultRalphConfig() as unknown as Record<string, unknown>,
			});
		}

		res.setHeader('ETag', String(record.rev));
		return res.json(record);
	});

	router.put('/projects/:projectId/ralph/config', (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		if (!deps.ralphConfigs) return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });

		const parseResult = RalphConfigSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const expectedRev = parseIfMatchRev(req.headers['if-match']);
		try {
			const updated = deps.ralphConfigs.upsertConfig({
				projectId,
				expectedRev,
				config: parseResult.data as unknown as Record<string, unknown>,
			});
			res.setHeader('ETag', String(updated.rev));
			return res.json(updated);
		} catch (err) {
			if (err instanceof RalphConfigRevisionConflictError) {
				return res
					.status(409)
					.json({ error: err.message, currentRev: err.currentRev, providedRev: err.providedRev });
			}
			log.error('admin.ralph.config.update.failed', {
				message: 'Failed to update ralph config',
				err: { message: err instanceof Error ? err.message : String(err) },
				data: { projectId },
			});
			return res
				.status(400)
				.json({ error: err instanceof Error ? err.message : 'failed to update config' });
		}
	});

	router.post('/projects/:projectId/ralph/config/reset', (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		if (!deps.ralphConfigs) return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });
		const updated = deps.ralphConfigs.resetToDefault({
			projectId,
			defaultConfig: getDefaultRalphConfig() as unknown as Record<string, unknown>,
		});
		res.setHeader('ETag', String(updated.rev));
		return res.json(updated);
	});

	// -------------------------------------------------------------------------
	// Runs
	// -------------------------------------------------------------------------

	router.post('/projects/:projectId/ralph/runs', (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		if (!deps.ralphRuns || !deps.ralphIterations || !deps.ralphConfigs) {
			return res.status(501).json({ error: 'ralph not enabled' });
		}
		if (!deps.specsRepo) return res.status(501).json({ error: 'specs repo not configured' });
		if (!deps.projectRosters)
			return res.status(501).json({ error: 'project rosters not configured' });

		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });

		const parseResult = KickoffSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { specSlug } = parseResult.data;
		const mode = parseResult.data.mode as RalphMode;

		const spec = deps.specsRepo.getSpec(projectId, specSlug);
		if (!spec) return res.status(404).json({ error: 'spec not found' });

		const existing = deps.ralphRuns.findActiveRunForProject(projectId);
		if (existing) {
			return res.status(409).json({
				error: 'an active ralph run already exists for this project',
				active: existing,
			});
		}

		// Ensure config exists; snapshot it for this run.
		let cfg = deps.ralphConfigs.getConfig(projectId);
		if (!cfg) {
			cfg = deps.ralphConfigs.resetToDefault({
				projectId,
				defaultConfig: getDefaultRalphConfig() as unknown as Record<string, unknown>,
			});
		}
		const cfgParse = RalphConfigSchema.safeParse(cfg.config);
		if (!cfgParse.success) {
			return res.status(400).json({ error: `invalid ralph config: ${cfgParse.error.message}` });
		}
		const configSnapshot = cfgParse.data as unknown as Record<string, unknown>;

		const startStep = parseResult.data.startStep ?? (mode === 'build' ? 'build' : 'plan');
		const stateInit = RalphRunStateSchema.parse({
			v: 1,
			nextIterationIndex: 0,
			nextStepKind: startStep,
			activeChildRunId: null,
			activeStepKind: null,
			planIterationCount: 0,
			buildIterationCount: 0,
			consecutiveFailures: 0,
			lastReportDone: false,
		});

		const rootRunId = `ralph_${randomUUID()}`;
		const requestedBy = (req.headers['x-wrkq-actor'] as string | undefined) ?? undefined;

		try {
			const created = deps.ralphRuns.createRun({
				rootRunId,
				projectId,
				specSlug: spec.slug,
				specRev: spec.rev,
				mode,
				status: 'queued',
				requestedBy,
				configSnapshot,
				state: stateInit as unknown as Record<string, unknown>,
			});
			return res.status(201).json(created);
		} catch (err) {
			log.error('admin.ralph.run.create.failed', {
				message: 'Failed to create ralph run',
				err: { message: err instanceof Error ? err.message : String(err) },
				data: { projectId, specSlug, mode },
			});
			return res
				.status(400)
				.json({ error: err instanceof Error ? err.message : 'failed to create run' });
		}
	});

	router.get('/projects/:projectId/ralph/runs', (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		if (!deps.ralphRuns) return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });
		const { status, limit, offset } = req.query as {
			status?: string;
			limit?: string;
			offset?: string;
		};
		const runs = deps.ralphRuns.listRuns({
			projectId,
			status: status as RalphRunStatus | undefined,
			limit: limit ? Number.parseInt(limit, 10) : undefined,
			offset: offset ? Number.parseInt(offset, 10) : undefined,
		});
		return res.json({ runs });
	});

	router.get('/projects/:projectId/ralph/runs/:rootRunId', (req, res) => {
		const { projectId, rootRunId } = req.params as { projectId: ProjectId; rootRunId: string };
		if (!deps.ralphRuns || !deps.ralphIterations)
			return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });
		const run = deps.ralphRuns.getRun(rootRunId);
		if (!run || run.projectId !== projectId)
			return res.status(404).json({ error: 'run not found' });
		const iterations = deps.ralphIterations.listIterations({ rootRunId, limit: 200 });
		return res.json({ run, iterations });
	});

	router.get('/projects/:projectId/ralph/runs/:rootRunId/iterations', (req, res) => {
		const { projectId, rootRunId } = req.params as { projectId: ProjectId; rootRunId: string };
		if (!deps.ralphIterations || !deps.ralphRuns)
			return res.status(501).json({ error: 'ralph not enabled' });
		const project = deps.registry.getProject(projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });
		const run = deps.ralphRuns.getRun(rootRunId);
		if (!run || run.projectId !== projectId)
			return res.status(404).json({ error: 'run not found' });
		const { limit, offset } = req.query as { limit?: string; offset?: string };
		const iterations = deps.ralphIterations.listIterations({
			rootRunId,
			limit: limit ? Number.parseInt(limit, 10) : undefined,
			offset: offset ? Number.parseInt(offset, 10) : undefined,
		});
		return res.json({ iterations });
	});

	function updateRunStatus(
		projectId: ProjectId,
		rootRunId: string,
		status: RalphRunStatus,
		res: Response,
	): void {
		if (!deps.ralphRuns) {
			res.status(501).json({ error: 'ralph not enabled' });
			return;
		}
		const run = deps.ralphRuns.getRun(rootRunId);
		if (!run || run.projectId !== projectId) {
			res.status(404).json({ error: 'run not found' });
			return;
		}
		const updated = deps.ralphRuns.updateRun(rootRunId, {
			status,
			updatedAt: Date.now(),
		});
		res.json(updated);
	}

	router.post('/projects/:projectId/ralph/runs/:rootRunId/pause', (req, res) => {
		const { projectId, rootRunId } = req.params as { projectId: ProjectId; rootRunId: string };
		if (!deps.ralphRuns) return res.status(501).json({ error: 'ralph not enabled' });
		const run = deps.ralphRuns.getRun(rootRunId);
		if (!run || run.projectId !== projectId)
			return res.status(404).json({ error: 'run not found' });
		const state = RalphRunStateSchema.safeParse(run.state);
		if (!state.success)
			return res.status(400).json({ error: `invalid run state: ${state.error.message}` });
		const nextStatus: RalphRunStatus = state.data.activeChildRunId ? 'pausing' : 'paused';
		return res.json(
			deps.ralphRuns.updateRun(rootRunId, { status: nextStatus, updatedAt: Date.now() }),
		);
	});

	router.post('/projects/:projectId/ralph/runs/:rootRunId/resume', (req, res) => {
		const { projectId, rootRunId } = req.params as { projectId: ProjectId; rootRunId: string };
		updateRunStatus(projectId, rootRunId, 'running' as RalphRunStatus, res);
	});

	router.post('/projects/:projectId/ralph/runs/:rootRunId/cancel', (req, res) => {
		const { projectId, rootRunId } = req.params as { projectId: ProjectId; rootRunId: string };
		if (!deps.ralphRuns) return res.status(501).json({ error: 'ralph not enabled' });
		const run = deps.ralphRuns.getRun(rootRunId);
		if (!run || run.projectId !== projectId)
			return res.status(404).json({ error: 'run not found' });
		const state = RalphRunStateSchema.safeParse(run.state);
		if (!state.success)
			return res.status(400).json({ error: `invalid run state: ${state.error.message}` });
		const active = state.data.activeChildRunId;
		if (active) {
			try {
				deps.runs.cancelRun(projectId, active as RunId);
			} catch {
				// ignore
			}
			return res.json(
				deps.ralphRuns.updateRun(rootRunId, {
					status: 'cancelling' as RalphRunStatus,
					updatedAt: Date.now(),
				}),
			);
		}
		return res.json(
			deps.ralphRuns.updateRun(rootRunId, {
				status: 'cancelled' as RalphRunStatus,
				updatedAt: Date.now(),
				completedAt: Date.now(),
			}),
		);
	});

	// Preflight check endpoint - validates project is ready for ralph runs
	router.get('/projects/:projectId/ralph/preflight', async (req, res) => {
		const { projectId } = req.params as { projectId: ProjectId };
		const checks: PreflightCheck[] = [];
		let ready = true;

		// Check 1: Ralph enabled
		if (!deps.ralphConfigs || !deps.ralphRuns || !deps.ralphIterations) {
			checks.push({
				id: 'ralph-enabled',
				label: 'Ralph enabled',
				status: 'fail',
				message: 'Ralph repositories not configured on server',
			});
			return res.json({ ready: false, checks });
		}
		checks.push({ id: 'ralph-enabled', label: 'Ralph enabled', status: 'pass' });

		// Check 2: Project exists
		const project = deps.registry.getProject(projectId);
		if (!project) {
			checks.push({
				id: 'project-exists',
				label: 'Project exists',
				status: 'fail',
				message: `Project '${projectId}' not found`,
			});
			return res.json({ ready: false, checks });
		}
		checks.push({ id: 'project-exists', label: 'Project exists', status: 'pass' });

		// Check 3: Get config (auto-creates if missing)
		let config = deps.ralphConfigs.getConfig(projectId);
		if (!config) {
			config = deps.ralphConfigs.resetToDefault({
				projectId,
				defaultConfig: getDefaultRalphConfig() as unknown as Record<string, unknown>,
			});
		}
		const cfgParse = RalphConfigSchema.safeParse(config.config);
		if (!cfgParse.success) {
			checks.push({
				id: 'config-valid',
				label: 'Config valid',
				status: 'fail',
				message: `Invalid ralph config: ${cfgParse.error.message}`,
			});
			ready = false;
		} else {
			checks.push({ id: 'config-valid', label: 'Config valid', status: 'pass' });
		}
		const cfg = cfgParse.success ? cfgParse.data : getDefaultRalphConfig();

		// Check 4: Roster exists
		if (!deps.projectRosters) {
			checks.push({
				id: 'roster-enabled',
				label: 'Roster enabled',
				status: 'fail',
				message: 'Project rosters not configured on server',
			});
			return res.json({ ready: false, checks });
		}

		const roster = deps.projectRosters.getRoster(projectId);
		if (!roster) {
			checks.push({
				id: 'roster-exists',
				label: 'Roster exists',
				status: 'fail',
				message: 'No roster configured for this project',
			});
			ready = false;
		} else {
			checks.push({ id: 'roster-exists', label: 'Roster exists', status: 'pass' });
		}

		// Check 5 & 6: Required roles exist and are active
		const requiredRoles = [
			{ roleName: cfg.plannerRoleName, label: 'Planner role', aspTarget: 'ralph-plan' },
			{ roleName: cfg.builderRoleName, label: 'Builder role', aspTarget: 'ralph-build' },
		];

		for (const { roleName, label, aspTarget } of requiredRoles) {
			const member = roster?.members.find((m) => m.roleName === roleName);
			if (!member) {
				checks.push({
					id: `role-${roleName}`,
					label: `${label} (${roleName})`,
					status: 'fail',
					message: `Roster member '${roleName}' not found`,
					fix: {
						action: 'Create roster member',
						endpoint: `PUT /admin/projects/${projectId}/roster/roles/${roleName}`,
						body: { model: 'sonnet', backendKind: 'asp', agentTarget: aspTarget, state: 'active' },
					},
				});
				ready = false;
			} else if (member.state !== 'active') {
				checks.push({
					id: `role-${roleName}`,
					label: `${label} (${roleName})`,
					status: 'fail',
					message: `Roster member '${roleName}' is '${member.state}', expected 'active'`,
					fix: {
						action: 'Activate roster member',
						endpoint: `PUT /admin/projects/${projectId}/roster/roles/${roleName}`,
						body: { state: 'active' },
					},
				});
				ready = false;
			} else {
				checks.push({
					id: `role-${roleName}`,
					label: `${label} (${roleName})`,
					status: 'pass',
				});

				// Check ASP target validity
				const targetName = member.agentTarget ?? roleName;
				try {
					const result = await validateTarget(project.rootDir, targetName);
					if (!result.valid) {
						checks.push({
							id: `asp-target-${roleName}`,
							label: `ASP target (${targetName})`,
							status: 'fail',
							message: result.error ?? `Invalid ASP target: ${targetName}`,
						});
						ready = false;
					} else {
						checks.push({
							id: `asp-target-${roleName}`,
							label: `ASP target (${targetName})`,
							status: 'pass',
						});
					}
				} catch (err) {
					checks.push({
						id: `asp-target-${roleName}`,
						label: `ASP target (${targetName})`,
						status: 'warn',
						message: `Could not validate ASP target: ${err instanceof Error ? err.message : String(err)}`,
					});
				}
			}
		}

		// Check 7: Specs available
		if (deps.specsRepo) {
			const specs = deps.specsRepo.listSpecs(projectId);
			if (specs.length === 0) {
				checks.push({
					id: 'specs-available',
					label: 'Specs available',
					status: 'warn',
					message: 'No specs found for this project - create one to run ralph',
				});
			} else {
				checks.push({
					id: 'specs-available',
					label: 'Specs available',
					status: 'pass',
					message: `${specs.length} spec(s) available`,
				});
			}
		}

		return res.json({ ready, checks } satisfies PreflightResult);
	});
}

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { type Router, raw } from 'express';
import {
	SYSTEM_ACTOR_SLUG,
	WrkqCliError,
	WrkqDbUnavailableError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	applyProjectPrefix,
	asyncHandler,
	copyDirIfExists,
	createTarball,
	createTempDir,
	ensureProjectActor,
	extractTarball,
	getCanonicalWrkqDbPath,
	getWrkqEnabledProjects,
	getWrkqProject,
	isUnknownFlagError,
	parseJsonSafe,
	projectRootPath,
	resolveWrkqDbPath,
	syncExportRequestSchema,
	syncImportResponseSchema,
	writeJson,
} from './shared.js';

export function registerWrkqSyncRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory, stateDir } = deps;

	router.post(
		'/sync/export',
		asyncHandler(async (req, res) => {
			const data = syncExportRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, data.projectId);
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);
			const exportDir = await createTempDir(stateDir, 'export-');
			const archivePath = join(exportDir, `wrkq-export-${data.projectId}-${randomUUID()}.tar.gz`);
			const bundleDir = join(exportDir, 'bundle');

			try {
				await writeJson(join(exportDir, 'manifest.json'), {
					project_id: data.projectId,
					scope: data.scope,
					exported_at: new Date().toISOString(),
					cursor: data.since ?? null,
				});
				await fs.copyFile(dbPath, join(exportDir, 'wrkq.db'));
				if (data.includeAttachments) {
					const attachDir = process.env.WRKQ_ATTACH_DIR;
					if (attachDir) {
						await copyDirIfExists(attachDir, join(exportDir, 'attachments'));
					}
				}

				await fs.mkdir(bundleDir, { recursive: true });
				const baseArgs = ['bundle', 'create', '--out', bundleDir];
				if (data.includeAttachments) baseArgs.push('--with-attachments');
				if (!data.includeEvents) baseArgs.push('--no-events');

				const scopedArgs = [...baseArgs];
				if (data.scope === 'project') {
					scopedArgs.push('--project', rootPath);
					for (const path of data.paths ?? []) {
						scopedArgs.push('--path-prefix', applyProjectPrefix(path, rootPath));
					}
				}
				if (data.includeRefs) scopedArgs.push('--include-refs');

				try {
					await wrkqCli.runText(scopedArgs, { dbPath });
				} catch (err) {
					if (isUnknownFlagError(err)) {
						await wrkqCli.runText(baseArgs, { dbPath });
					} else {
						throw err;
					}
				}

				await createTarball(exportDir, archivePath);
			} catch (err) {
				await fs.rm(exportDir, { recursive: true, force: true });
				throw err;
			}

			res.download(archivePath, `wrkq-export-${data.projectId}.tar.gz`, async (err) => {
				await fs.rm(exportDir, { recursive: true, force: true });
				if (err) {
					console.warn('Failed to send wrkq export archive', err);
				}
			});
		}),
	);

	router.post(
		'/sync/import',
		raw({ type: '*/*', limit: '500mb' }),
		asyncHandler(async (req, res) => {
			if (!Buffer.isBuffer(req.body)) {
				throw new WrkqNotSupportedError('Expected binary bundle archive');
			}
			const canonicalDbPath = getCanonicalWrkqDbPath();
			const fallbackProject = getWrkqEnabledProjects(registry)[0];
			const dbPath =
				canonicalDbPath ?? (fallbackProject ? resolveWrkqDbPath(fallbackProject) : undefined);
			if (!dbPath) throw new WrkqDbUnavailableError('No wrkq database configured');

			const importDir = await createTempDir(stateDir, 'import-');
			const archivePath = join(importDir, 'bundle.tar.gz');
			let responseBody: unknown;
			let status = 200;

			try {
				await fs.writeFile(archivePath, req.body as Buffer);
				await extractTarball(archivePath, importDir);
				const bundleDir = join(importDir, 'bundle');
				const bundleExists = await fs
					.stat(bundleDir)
					.then(() => true)
					.catch(() => false);
				const applyFrom = bundleExists ? bundleDir : importDir;

				try {
					await ensureProjectActor(wrkqCli, actorDirectory, dbPath, SYSTEM_ACTOR_SLUG);
					const result = (await wrkqCli.runAdmJson(['bundle', 'apply', '--from', applyFrom], {
						dbPath,
						actor: SYSTEM_ACTOR_SLUG,
					})) as Record<string, unknown> | null;
					responseBody = syncImportResponseSchema.parse({
						applied: Number(result?.tasks_applied ?? 0),
						skipped: Number(result?.tasks_failed ?? 0),
						conflicts: Number((result?.conflicts as string[] | undefined)?.length ?? 0),
						conflictTasks: (result?.conflicts as string[] | undefined) ?? [],
						message: (result?.errors as string[] | undefined)?.join('; ') ?? undefined,
					});
				} catch (err) {
					if (err instanceof WrkqCliError) {
						const parsed = parseJsonSafe(err.stdout) as Record<string, unknown> | null;
						if (parsed) {
							const conflicts = (parsed.conflicts as string[] | undefined) ?? [];
							status = err.code === 4 || conflicts.length > 0 ? 409 : 500;
							responseBody = syncImportResponseSchema.parse({
								applied: Number(parsed.tasks_applied ?? 0),
								skipped: Number(parsed.tasks_failed ?? 0),
								conflicts: Number(conflicts.length),
								conflictTasks: conflicts,
								message: (parsed.errors as string[] | undefined)?.join('; ') ?? err.message,
							});
						} else {
							throw err;
						}
					} else {
						throw err;
					}
				}
			} finally {
				await fs.rm(importDir, { recursive: true, force: true });
			}

			res.status(status).json(responseBody);
		}),
	);
}

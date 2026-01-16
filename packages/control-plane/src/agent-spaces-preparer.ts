import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectConfig, Run, SessionId, SessionRecord } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { AgentSpacesService } from './agent-spaces-integration.js';
import type { InjectionRegistry } from './injection-registry.js';
import type { ISessionRepository } from './repository-interfaces.js';
import { parseSkillFrontmatter } from './skills/frontmatter.js';
import { resolveAgentConfigForRun } from './work-items/agent-config-resolver.js';
import { getRoleDefinition } from './work-items/roles.js';

const log = createLogger({ component: 'control-plane' });

export type AgentSpaceSkill = {
	name: string;
	markdown: string;
	contentHash: string;
	sourcePath: string;
};

export interface AgentSpacesPrepareResult {
	skills: AgentSpaceSkill[];
	sessionRecord?: SessionRecord;
}

function hashContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

export class AgentSpacesPreparer {
	constructor(
		private readonly deps: {
			agentSpaces?: AgentSpacesService | null;
			injections: InjectionRegistry;
			sessionRepo: ISessionRepository;
		},
	) {}

	async prepare(options: {
		project: ProjectConfig;
		run: Run;
		sessionId?: SessionId;
		sessionRecord?: SessionRecord;
	}): Promise<AgentSpacesPrepareResult> {
		const { project, run, sessionId } = options;
		let sessionRecord = options.sessionRecord;
		const agentSpaceSkills: AgentSpaceSkill[] = [];

		const agentConfig = resolveAgentConfigForRun(run, project, getRoleDefinition);
		const effectiveAspTarget = agentConfig.aspTarget ?? project.aspTarget;
		const effectiveProject = effectiveAspTarget
			? { ...project, aspTarget: effectiveAspTarget }
			: project;

		const hasAgentSpacesConfig =
			(project.agentSpaces && project.agentSpaces.length > 0) || Boolean(effectiveAspTarget);

		if (this.deps.agentSpaces && hasAgentSpacesConfig) {
			try {
				const materialized = await this.deps.agentSpaces.materializeForProject(effectiveProject);
				if (materialized) {
					log.info('run.agent-spaces.materialized', {
						message: `Materialized ${materialized.pluginDirs.length} agent space plugins`,
						trace: { projectId: run.projectId, runId: run.runId },
						data: {
							refs: materialized.refs,
							envHash: materialized.envHash,
							plugins: materialized.pluginDirs.length,
							skills: materialized.skills.length,
						},
					});

					for (const skill of materialized.skills) {
						try {
							const markdown = await readFile(skill.sourcePath, 'utf8');
							if (agentSpaceSkills.some((entry) => entry.name === skill.name)) {
								log.warn('run.agent-spaces.skill-duplicate', {
									message: `Duplicate agent space skill name: ${skill.name}`,
									trace: { projectId: run.projectId, runId: run.runId },
									data: { name: skill.name, path: skill.sourcePath },
								});
								continue;
							}
							const contentHash = hashContent(markdown);
							agentSpaceSkills.push({
								name: skill.name,
								markdown,
								contentHash,
								sourcePath: skill.sourcePath,
							});
							log.info('run.agent-spaces.skill-loaded', {
								message: `Loaded agent space skill: ${skill.name}`,
								trace: { projectId: run.projectId, runId: run.runId },
								data: { name: skill.name, path: skill.sourcePath },
							});
						} catch (err) {
							log.warn('run.agent-spaces.skill-read-failed', {
								message: `Failed to read skill: ${skill.name}`,
								trace: { projectId: run.projectId, runId: run.runId },
								err: { message: err instanceof Error ? err.message : String(err) },
							});
						}
					}

					if (sessionId) {
						const validPluginDirs: string[] = [];
						for (const pluginDir of materialized.pluginDirs) {
							const pluginManifest = join(pluginDir, '.claude-plugin', 'plugin.json');
							try {
								await stat(pluginManifest);
								validPluginDirs.push(pluginDir);
							} catch (err) {
								log.warn('run.agent-spaces.plugin-missing', {
									message: 'Agent space plugin manifest missing',
									trace: { projectId: run.projectId, runId: run.runId, sessionId },
									data: { pluginDir, pluginManifest },
									err: { message: err instanceof Error ? err.message : String(err) },
								});
							}
						}

						if (validPluginDirs.length > 0) {
							const existingConfig = (sessionRecord?.backend?.config ?? {}) as Record<
								string,
								unknown
							>;
							const existingDirs = Array.isArray(existingConfig.pluginDirs)
								? existingConfig.pluginDirs.filter((entry) => typeof entry === 'string')
								: [];
							const nextDirs = [...existingDirs];
							for (const pluginDir of validPluginDirs) {
								if (!nextDirs.includes(pluginDir)) {
									nextDirs.push(pluginDir);
								}
							}
							const nextConfig = { ...existingConfig, pluginDirs: nextDirs };
							sessionRecord = this.deps.sessionRepo.updateSession(sessionId, {
								backend: {
									config: nextConfig,
								},
							});
							log.info('run.agent-spaces.plugin-configured', {
								message: 'Configured agent space plugins for session',
								trace: { projectId: run.projectId, runId: run.runId, sessionId },
								data: { pluginDirs: nextDirs },
							});
						}
					}

					if (materialized.pluginDirs.length === 0) {
						log.warn('run.agent-spaces.materialize-empty', {
							message: 'Agent spaces returned no Claude plugins',
							trace: { projectId: run.projectId, runId: run.runId, sessionId },
							data: { refs: materialized.refs },
						});
					}
				} else {
					log.warn('run.agent-spaces.materialize-empty', {
						message: 'Agent spaces returned no materialization',
						trace: { projectId: run.projectId, runId: run.runId, sessionId },
						data: { spaces: project.agentSpaces, aspTarget: effectiveAspTarget },
					});
				}
			} catch (err) {
				log.error('run.agent-spaces.materialize-failed', {
					message: 'Failed to materialize agent spaces',
					trace: { projectId: run.projectId, runId: run.runId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
				// Continue without agent spaces - don't fail the run
			}
		} else if (hasAgentSpacesConfig) {
			log.warn('run.agent-spaces.service-missing', {
				message: 'Agent spaces configured but service is not available',
				trace: { projectId: run.projectId, runId: run.runId, sessionId },
				data: { spaces: project.agentSpaces, aspTarget: effectiveAspTarget },
			});
		}

		if (sessionId && agentSpaceSkills.length > 0) {
			const existing = this.deps.injections
				.list(sessionId)
				.filter((entry) => entry.kind === 'skill' && entry.actor === 'agent-spaces');
			const existingByName = new Map<string, (typeof existing)[number]>();
			for (const entry of existing) {
				const prior = existingByName.get(entry.name);
				if (!prior) {
					existingByName.set(entry.name, entry);
					continue;
				}
				const keep = prior.injectedAt >= entry.injectedAt ? prior : entry;
				const drop = keep === prior ? entry : prior;
				this.deps.injections.remove(sessionId, drop.injectionId);
				existingByName.set(entry.name, keep);
			}

			const desiredNames = new Set(agentSpaceSkills.map((skill) => skill.name));
			for (const entry of existingByName.values()) {
				if (!desiredNames.has(entry.name)) {
					this.deps.injections.remove(sessionId, entry.injectionId);
				}
			}

			for (const skill of agentSpaceSkills) {
				const existingEntry = existingByName.get(skill.name);
				if (existingEntry && existingEntry.contentHash === skill.contentHash) {
					continue;
				}
				if (existingEntry) {
					this.deps.injections.remove(sessionId, existingEntry.injectionId);
				}

				const parsed = parseSkillFrontmatter(skill.markdown);
				if (parsed.name && parsed.name !== skill.name) {
					log.warn('run.agent-spaces.skill-frontmatter-mismatch', {
						message: `Skill frontmatter name mismatch for ${skill.name}`,
						trace: { projectId: run.projectId, runId: run.runId },
						data: { name: skill.name, frontmatterName: parsed.name, path: skill.sourcePath },
					});
				}

				const description = parsed.description ?? `Skill: ${skill.name}`;
				try {
					this.deps.injections.create(sessionId, {
						kind: 'skill',
						name: skill.name,
						description,
						markdown: skill.markdown,
						scope: 'session',
						reason: 'agent-space',
						actor: 'agent-spaces',
					});
				} catch (err) {
					log.warn('run.agent-spaces.skill-injection-failed', {
						message: `Failed to inject agent space skill: ${skill.name}`,
						trace: { projectId: run.projectId, runId: run.runId },
						err: { message: err instanceof Error ? err.message : String(err) },
					});
				}
			}
		}

		return { skills: agentSpaceSkills, sessionRecord };
	}
}

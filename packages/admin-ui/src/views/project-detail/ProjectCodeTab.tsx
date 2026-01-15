import { InlineError } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation, useApiQuery } from '@/hooks';
import {
	createProjectCode,
	deleteProjectCode,
	dematerializeProject,
	disableProjectCode,
	enableProjectCode,
	getProjectCode,
	materializeProject,
	updateProjectCode,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type {
	ProjectCode,
	ProjectDematerializeResponse,
	ProjectMaterializedManifest,
	SessionBackendConfig,
} from '@/types/api';
import {
	AlertTriangle,
	Code2,
	DownloadCloud,
	FileText,
	FolderSync,
	Loader2,
	Plug,
	Plus,
	RefreshCw,
	Sparkles,
	UploadCloud,
	Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CodeEditorModal, type CodeEditorState } from './code/CodeEditorModal';
import { CodeSection } from './code/CodeSection';
import { SkillResourcesModal } from './code/SkillResourcesModal';
import { formatShortDate, shortHash } from './utils';

const POLLING_INTERVAL = 30000;

interface ProjectCodeTabProps {
	projectId: string;
	sessionBackend?: SessionBackendConfig;
}

export function ProjectCodeTab({ projectId, sessionBackend }: ProjectCodeTabProps) {
	const toast = useToast();
	const [searchQuery, setSearchQuery] = useState('');
	const [filterKind, setFilterKind] = useState<'all' | ProjectCode['kind']>('all');
	const [showAddMenu, setShowAddMenu] = useState(false);
	const [editorState, setEditorState] = useState<CodeEditorState | null>(null);
	const [resourcesEntry, setResourcesEntry] = useState<ProjectCode | null>(null);

	const {
		data: code,
		isLoading,
		error,
		refetch,
		isFetching,
	} = useApiQuery(['project-code', projectId], () => getProjectCode(projectId), {
		enabled: !!projectId,
		refetchInterval: POLLING_INTERVAL,
	});

	const initialMaterializedDir =
		sessionBackend && sessionBackend.kind === 'pi' ? sessionBackend.materializedDir || '' : '';
	const [materializeDirOverride, setMaterializeDirOverride] = useState(initialMaterializedDir);
	const [deleteMissing, setDeleteMissing] = useState(true);
	const [lastManifest, setLastManifest] = useState<ProjectMaterializedManifest | null>(null);
	const [lastDematerialize, setLastDematerialize] = useState<ProjectDematerializeResponse | null>(
		null,
	);

	useEffect(() => {
		if (sessionBackend && sessionBackend.kind === 'pi') {
			setMaterializeDirOverride(sessionBackend.materializedDir || '');
		}
	}, [sessionBackend]);

	const { mutate: doCreateCode, isPending: isCreating } = useApiMutation(
		(payload: Parameters<typeof createProjectCode>[1]) => createProjectCode(projectId, payload),
	);
	const { mutate: doUpdateCode, isPending: isUpdating } = useApiMutation(
		(args: { codeId: string; payload: Parameters<typeof updateProjectCode>[2] }) =>
			updateProjectCode(projectId, args.codeId, args.payload),
	);
	const { mutate: doDeleteCode } = useApiMutation((codeId: string) =>
		deleteProjectCode(projectId, codeId),
	);
	const { mutate: doEnableCode } = useApiMutation((codeId: string) =>
		enableProjectCode(projectId, codeId),
	);
	const { mutate: doDisableCode } = useApiMutation((codeId: string) =>
		disableProjectCode(projectId, codeId),
	);
	const { mutate: doMaterialize, isPending: isMaterializing } = useApiMutation(
		(options: Parameters<typeof materializeProject>[1]) => materializeProject(projectId, options),
	);
	const { mutate: doDematerialize, isPending: isDematerializing } = useApiMutation(
		(options: Parameters<typeof dematerializeProject>[1]) =>
			dematerializeProject(projectId, options),
	);

	const filtered = useMemo(() => {
		if (!code) return { skills: [], hooks: [], tools: [] };
		const matches = (entry: ProjectCode) => {
			if (!searchQuery) return true;
			const query = searchQuery.toLowerCase();
			return (
				entry.name.toLowerCase().includes(query) ||
				(entry.kind === 'skill' && entry.description.toLowerCase().includes(query)) ||
				(entry.kind === 'tool' && entry.description.toLowerCase().includes(query)) ||
				(entry.kind === 'hook' && entry.events.join(',').toLowerCase().includes(query))
			);
		};
		return {
			skills: code.skills.filter(matches),
			hooks: code.hooks.filter(matches),
			tools: code.tools.filter(matches),
		};
	}, [code, searchQuery]);

	const totalCount =
		(code?.skills.length ?? 0) + (code?.hooks.length ?? 0) + (code?.tools.length ?? 0);

	const handleToggleEnabled = async (entry: ProjectCode) => {
		try {
			if (entry.enabled) {
				await doDisableCode(entry.codeId);
			} else {
				await doEnableCode(entry.codeId);
			}
			toast.success(`Code ${entry.enabled ? 'disabled' : 'enabled'}`);
			refetch();
		} catch (err) {
			toast.error('Failed to update code', err instanceof Error ? err.message : undefined);
		}
	};

	const handleDelete = async (entry: ProjectCode) => {
		try {
			await doDeleteCode(entry.codeId);
			toast.success('Code deleted');
			refetch();
		} catch (err) {
			toast.error('Failed to delete code', err instanceof Error ? err.message : undefined);
		}
	};

	const handleMaterialize = async () => {
		try {
			const result = await doMaterialize({
				outputDir: materializeDirOverride || undefined,
			});
			if (result) {
				setLastManifest(result.manifest);
				toast.success('Unpacked to materialized directory');
			}
		} catch (err) {
			toast.error('Failed to unpack', err instanceof Error ? err.message : undefined);
		}
	};

	const handleDematerialize = async () => {
		try {
			const result = await doDematerialize({
				inputDir: materializeDirOverride || undefined,
				deleteMissing,
				actor: 'admin-ui',
			});
			if (result) {
				setLastDematerialize(result);
				toast.success('Packed back to control plane');
				refetch();
			}
		} catch (err) {
			toast.error('Failed to pack', err instanceof Error ? err.message : undefined);
		}
	};

	if (isLoading && !code) {
		return (
			<div className="space-y-4">
				<CardSkeleton />
				<CardSkeleton />
			</div>
		);
	}

	if (error) {
		return (
			<InlineError title="Failed to load space code" message={error.message} onRetry={refetch} />
		);
	}

	return (
		<div className="grid grid-cols-1 xl:grid-cols-[2fr_1fr] gap-6">
			<div className="space-y-4">
				<div className="rounded-lg border border-border bg-card p-4 space-y-4">
					<div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
						<div>
							<div className="flex items-center gap-2">
								<Code2 className="w-4 h-4 text-primary" />
								<h3 className="text-sm font-semibold">Project Code</h3>
								<span className="text-xs text-muted-foreground">({totalCount})</span>
							</div>
							<p className="text-xs text-muted-foreground mt-1">
								Skills, hooks, and tools persisted for this space.
							</p>
						</div>
						<div className="flex items-center gap-2">
							<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
								<RefreshCw className={cn('w-4 h-4 mr-2', isFetching && 'animate-spin')} />
								Refresh
							</Button>
							<div className="relative">
								<Button size="sm" onClick={() => setShowAddMenu(!showAddMenu)}>
									<Plus className="w-4 h-4 mr-2" />
									Add Code
								</Button>
								{showAddMenu && (
									<>
										<div className="fixed inset-0 z-10" onClick={() => setShowAddMenu(false)} />
										<div className="absolute right-0 mt-2 w-44 rounded-md border border-border bg-popover shadow-lg z-20">
											<button
												className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
												onClick={() => {
													setShowAddMenu(false);
													setEditorState({ mode: 'create', kind: 'skill' });
												}}
											>
												<FileText className="w-4 h-4" />
												Skill
											</button>
											<button
												className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
												onClick={() => {
													setShowAddMenu(false);
													setEditorState({ mode: 'create', kind: 'hook' });
												}}
											>
												<Plug className="w-4 h-4" />
												Hook
											</button>
											<button
												className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
												onClick={() => {
													setShowAddMenu(false);
													setEditorState({ mode: 'create', kind: 'tool' });
												}}
											>
												<Wrench className="w-4 h-4" />
												Tool
											</button>
										</div>
									</>
								)}
							</div>
						</div>
					</div>

					<div className="flex flex-col md:flex-row md:items-center gap-3">
						<div className="flex-1">
							<input
								value={searchQuery}
								onChange={(e) => setSearchQuery(e.target.value)}
								placeholder="Search code by name, description, or events..."
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							/>
						</div>
						<div className="flex items-center gap-2">
							{(['all', 'skill', 'hook', 'tool'] as const).map((kind) => (
								<button
									key={kind}
									onClick={() => setFilterKind(kind)}
									className={cn(
										'px-3 py-1.5 rounded-md text-xs uppercase tracking-wider border transition-colors',
										filterKind === kind
											? 'border-primary bg-primary/10 text-primary'
											: 'border-border text-muted-foreground hover:bg-muted/40',
									)}
								>
									{kind === 'all' ? 'All' : kind}
								</button>
							))}
						</div>
					</div>
				</div>

				{(filterKind === 'all' || filterKind === 'skill') && (
					<CodeSection
						title="Skills"
						icon={FileText}
						entries={filtered.skills}
						onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'skill', entry })}
						onToggle={handleToggleEnabled}
						onDelete={handleDelete}
						onViewResources={(entry) => setResourcesEntry(entry)}
					/>
				)}
				{(filterKind === 'all' || filterKind === 'hook') && (
					<CodeSection
						title="Hooks"
						icon={Plug}
						entries={filtered.hooks}
						onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'hook', entry })}
						onToggle={handleToggleEnabled}
						onDelete={handleDelete}
					/>
				)}
				{(filterKind === 'all' || filterKind === 'tool') && (
					<CodeSection
						title="Tools"
						icon={Wrench}
						entries={filtered.tools}
						onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'tool', entry })}
						onToggle={handleToggleEnabled}
						onDelete={handleDelete}
					/>
				)}
			</div>

			<div className="space-y-4">
				<div className="rounded-lg border border-border bg-card p-4 space-y-4">
					<div className="flex items-center justify-between">
						<div className="flex items-center gap-2 text-muted-foreground">
							<FolderSync className="w-4 h-4 text-primary" />
							<span className="text-xs uppercase tracking-wider">Dev Loop</span>
						</div>
						<div className="flex items-center gap-2 text-xs text-muted-foreground">
							<Sparkles className="w-3 h-3" />
							Materialize / Pack
						</div>
					</div>

					<div>
						<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">
							Materialized Dir
						</label>
						<input
							type="text"
							value={materializeDirOverride}
							onChange={(e) => setMaterializeDirOverride(e.target.value)}
							placeholder="Optional override"
							className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					</div>

					<label className="flex items-center gap-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							checked={deleteMissing}
							onChange={(e) => setDeleteMissing(e.target.checked)}
						/>
						Delete missing entries on pack
					</label>

					<div className="grid grid-cols-2 gap-2">
						<Button
							variant="outline"
							size="sm"
							onClick={handleMaterialize}
							disabled={isMaterializing}
						>
							{isMaterializing ? (
								<Loader2 className="w-4 h-4 animate-spin" />
							) : (
								<DownloadCloud className="w-4 h-4" />
							)}
							Unpack
						</Button>
						<Button size="sm" onClick={handleDematerialize} disabled={isDematerializing}>
							{isDematerializing ? (
								<Loader2 className="w-4 h-4 animate-spin" />
							) : (
								<UploadCloud className="w-4 h-4" />
							)}
							Pack
						</Button>
					</div>

					{lastManifest && (
						<div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
							<div className="flex items-center justify-between text-muted-foreground">
								<span>Last unpack</span>
								<span className="font-mono">{formatShortDate(lastManifest.generatedAt)}</span>
							</div>
							<div className="flex items-center justify-between">
								<span>Entries</span>
								<span className="font-mono">{lastManifest.entries.length}</span>
							</div>
							{lastManifest.systemPromptHash && (
								<div className="flex items-center justify-between">
									<span>System Prompt</span>
									<span className="font-mono">{shortHash(lastManifest.systemPromptHash)}</span>
								</div>
							)}
						</div>
					)}

					{lastDematerialize && (
						<div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
							<div className="flex items-center justify-between text-muted-foreground">
								<span>Last pack</span>
								<span className="font-mono">manifest.json</span>
							</div>
							<div className="grid grid-cols-2 gap-2">
								<div>
									<span className="text-muted-foreground">Created</span>
									<div className="font-mono">{lastDematerialize.created.length}</div>
								</div>
								<div>
									<span className="text-muted-foreground">Updated</span>
									<div className="font-mono">{lastDematerialize.updated.length}</div>
								</div>
								<div>
									<span className="text-muted-foreground">Deleted</span>
									<div className="font-mono">{lastDematerialize.deleted.length}</div>
								</div>
								<div>
									<span className="text-muted-foreground">Unchanged</span>
									<div className="font-mono">{lastDematerialize.unchanged.length}</div>
								</div>
							</div>
							{lastDematerialize.systemPromptUpdated && (
								<div className="flex items-center gap-2 text-status-warning">
									<AlertTriangle className="w-3 h-3" />
									System prompt updated
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			{editorState && (
				<CodeEditorModal
					projectId={projectId}
					state={editorState}
					onClose={() => setEditorState(null)}
					onCreate={async (payload) => {
						try {
							const result = await doCreateCode(payload);
							if (result?.success) {
								toast.success('Code created');
								setEditorState(null);
								refetch();
							}
						} catch (err) {
							toast.error('Failed to create code', err instanceof Error ? err.message : undefined);
						}
					}}
					onUpdate={async (codeId, payload) => {
						try {
							const result = await doUpdateCode({ codeId, payload });
							if (result?.success) {
								toast.success('Code updated');
								setEditorState(null);
								refetch();
							}
						} catch (err) {
							toast.error('Failed to update code', err instanceof Error ? err.message : undefined);
						}
					}}
					isSubmitting={isCreating || isUpdating}
				/>
			)}

			{resourcesEntry && resourcesEntry.kind === 'skill' && (
				<SkillResourcesModal entry={resourcesEntry} onClose={() => setResourcesEntry(null)} />
			)}
		</div>
	);
}

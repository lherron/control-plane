import { InlineError } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { ProjectCardSkeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { useToast } from '@/contexts';
import { useApiData, useApiMutation, useApiQuery } from '@/hooks';
import {
	createProject,
	deleteProject,
	getHarnessCapabilities,
	getProjectIntegrity,
	listBindings,
	listProjects,
	listSessions,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { CatalogIntegrityResult, ProjectConfig, SessionBackendKind } from '@/types/api';
import {
	AlertTriangle,
	ExternalLink,
	Filter,
	FolderKanban,
	Loader2,
	MoreVertical,
	Plus,
	Search,
	Settings,
	Shield,
	Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

export function Projects() {
	const [searchParams, setSearchParams] = useSearchParams();
	const [searchQuery, setSearchQuery] = useState('');
	const [showCreateModal, setShowCreateModal] = useState(searchParams.get('action') === 'create');
	const [deleteTarget, setDeleteTarget] = useState<ProjectConfig | null>(null);
	const [integrityByProject, setIntegrityByProject] = useState<
		Record<
			string,
			{
				status: 'idle' | 'loading' | 'ok' | 'issues' | 'error';
				issues?: CatalogIntegrityResult['issues'];
			}
		>
	>({});
	const [isCheckingIntegrity, setIsCheckingIntegrity] = useState(false);
	const toast = useToast();

	// Fetch data
	const {
		data: projects,
		isLoading: projectsLoading,
		error: projectsError,
		refetch,
	} = useApiData(listProjects);
	const { data: sessions } = useApiData(listSessions);
	const { data: bindings } = useApiData(listBindings);

	// Handle URL action param
	useEffect(() => {
		if (searchParams.get('action') === 'create') {
			setShowCreateModal(true);
			setSearchParams({});
		}
	}, [searchParams, setSearchParams]);

	const refreshIntegrity = async (projectList: ProjectConfig[] = projects || []) => {
		if (!projectList.length) return;
		setIsCheckingIntegrity(true);
		setIntegrityByProject((prev) => {
			const next = { ...prev };
			for (const project of projectList) {
				next[project.projectId] = { status: 'loading' };
			}
			return next;
		});

		const results = await Promise.allSettled(
			projectList.map((project) => getProjectIntegrity(project.projectId)),
		);

		setIntegrityByProject((prev) => {
			const next = { ...prev };
			results.forEach((result, index) => {
				const project = projectList[index];
				if (!project) return;
				if (result.status === 'fulfilled') {
					next[project.projectId] =
						result.value.issues.length > 0
							? { status: 'issues', issues: result.value.issues }
							: { status: 'ok', issues: [] };
				} else {
					next[project.projectId] = { status: 'error', issues: [] };
				}
			});
			return next;
		});
		setIsCheckingIntegrity(false);
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: refreshIntegrity is stable, only run when projects changes
	useEffect(() => {
		if (!projects || projects.length === 0) return;
		void refreshIntegrity(projects);
	}, [projects]);

	const filteredProjects = (projects || []).filter(
		(p) =>
			p.projectId.toLowerCase().includes(searchQuery.toLowerCase()) ||
			p.rootDir.toLowerCase().includes(searchQuery.toLowerCase()),
	);

	const getProjectStats = (projectId: string) => {
		const projectSessions = (sessions || []).filter((s) => s.projectId === projectId);
		const projectBindings = (bindings || []).filter((b) => b.projectId === projectId);
		const activeSessions = projectSessions.filter((s) => s.status === 'active').length;
		const hasErrors = projectSessions.some((s) => s.status === 'error');

		return {
			sessions: projectSessions.length,
			activeSessions,
			bindings: projectBindings.length,
			hasErrors,
		};
	};

	const handleCreateSuccess = () => {
		setShowCreateModal(false);
		refetch();
		toast.success('Project created', 'The project has been added to the control plane');
	};

	const handleDeleteSuccess = () => {
		setDeleteTarget(null);
		refetch();
		toast.success('Project deleted', 'The project has been removed from the control plane');
	};

	if (projectsLoading && !projects) {
		return (
			<div className="space-y-6">
				<div className="flex items-center justify-between">
					<div className="w-64 h-10 bg-muted/50 rounded-md animate-pulse" />
					<div className="w-28 h-9 bg-muted/50 rounded-md animate-pulse" />
				</div>
				<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
					{Array.from({ length: 6 }).map((_, i) => (
						<ProjectCardSkeleton key={i} />
					))}
				</div>
			</div>
		);
	}

	if (projectsError) {
		return (
			<InlineError
				title="Failed to load projects"
				message={projectsError.message}
				onRetry={refetch}
			/>
		);
	}

	return (
		<div className="space-y-6">
			{/* Header Actions */}
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-4">
					{/* Search */}
					<div className="relative">
						<Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
						<input
							type="text"
							placeholder="Search projects..."
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							className="w-64 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
						/>
					</div>

					{/* Filter */}
					<Button variant="outline" size="sm">
						<Filter className="w-4 h-4 mr-2" />
						Filter
					</Button>
				</div>

				<div className="flex items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={() => refreshIntegrity()}
						disabled={isCheckingIntegrity}
					>
						{isCheckingIntegrity ? (
							<Loader2 className="w-4 h-4 mr-2 animate-spin" />
						) : (
							<Shield className="w-4 h-4 mr-2" />
						)}
						Integrity
					</Button>
					<Button size="sm" onClick={() => setShowCreateModal(true)}>
						<Plus className="w-4 h-4 mr-2" />
						Add Project
					</Button>
				</div>
			</div>

			{/* Projects Grid */}
			<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
				{filteredProjects.map((project) => (
					<ProjectCard
						key={project.projectId}
						project={project}
						stats={getProjectStats(project.projectId)}
						integrity={integrityByProject[project.projectId]}
						onDelete={() => setDeleteTarget(project)}
					/>
				))}

				{filteredProjects.length === 0 && (
					<div className="col-span-full rounded-lg border border-border bg-card p-12 text-center">
						<FolderKanban className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
						<h3 className="text-lg font-medium mb-2">No projects found</h3>
						<p className="text-sm text-muted-foreground mb-4">
							{searchQuery
								? 'Try a different search term'
								: 'Get started by creating your first project'}
						</p>
						{!searchQuery && (
							<Button onClick={() => setShowCreateModal(true)}>
								<Plus className="w-4 h-4 mr-2" />
								Create Project
							</Button>
						)}
					</div>
				)}
			</div>

			{/* Create Modal */}
			{showCreateModal && (
				<CreateProjectModal
					onClose={() => setShowCreateModal(false)}
					onSuccess={handleCreateSuccess}
				/>
			)}

			{/* Delete Confirmation */}
			{deleteTarget && (
				<DeleteProjectModal
					project={deleteTarget}
					onClose={() => setDeleteTarget(null)}
					onSuccess={handleDeleteSuccess}
				/>
			)}
		</div>
	);
}

interface ProjectCardProps {
	project: ProjectConfig;
	stats: { sessions: number; activeSessions: number; bindings: number; hasErrors: boolean };
	integrity?: {
		status: 'idle' | 'loading' | 'ok' | 'issues' | 'error';
		issues?: CatalogIntegrityResult['issues'];
	};
	onDelete: () => void;
}

function ProjectCard({ project, stats, integrity, onDelete }: ProjectCardProps) {
	const [showMenu, setShowMenu] = useState(false);
	const status = stats.hasErrors ? 'error' : stats.activeSessions > 0 ? 'active' : 'idle';
	const integrityLabel =
		integrity?.status === 'issues'
			? `${integrity.issues?.length ?? 0} issues`
			: integrity?.status === 'ok'
				? 'clean'
				: integrity?.status === 'loading'
					? 'checking'
					: integrity?.status === 'error'
						? 'error'
						: 'unknown';

	return (
		<Link
			to={`/projects/${project.projectId}`}
			className="group relative rounded-lg border border-border bg-card overflow-hidden hover:border-primary/30 hover:bg-accent/30 transition-all block cursor-pointer"
		>
			{/* Header */}
			<div className="p-4 border-b border-border">
				<div className="flex items-start justify-between">
					<div className="space-y-1 min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<span className="font-mono text-sm font-semibold group-hover:text-primary transition-colors truncate">
								{project.projectId}
							</span>
							<StatusBadge status={status} showDot />
							{integrity && integrity.status === 'issues' && (
								<span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-status-warning bg-status-warning/10 px-2 py-0.5 rounded">
									<AlertTriangle className="w-3 h-3" />
									{integrityLabel}
								</span>
							)}
						</div>
						<p className="text-xs text-muted-foreground truncate">{project.rootDir}</p>
					</div>

					<div className="relative" onClick={(e) => e.preventDefault()}>
						<Button
							variant="ghost"
							size="icon"
							className="h-8 w-8 opacity-0 group-hover:opacity-100 transition-opacity"
							onClick={(e) => {
								e.preventDefault();
								e.stopPropagation();
								setShowMenu(!showMenu);
							}}
						>
							<MoreVertical className="w-4 h-4" />
						</Button>

						{showMenu && (
							<>
								<div
									className="fixed inset-0 z-10"
									onClick={(e) => {
										e.preventDefault();
										e.stopPropagation();
										setShowMenu(false);
									}}
								/>
								<div className="absolute right-0 top-full mt-1 w-40 rounded-md border border-border bg-popover shadow-lg z-20">
									<div className="py-1">
										<button
											className="w-full px-3 py-2 text-sm text-left hover:bg-muted flex items-center gap-2"
											onClick={(e) => {
												e.preventDefault();
												e.stopPropagation();
											}}
										>
											<Settings className="w-4 h-4" />
											Edit Config
										</button>
										<button
											className="w-full px-3 py-2 text-sm text-left hover:bg-muted flex items-center gap-2"
											onClick={(e) => {
												e.preventDefault();
												e.stopPropagation();
											}}
										>
											<ExternalLink className="w-4 h-4" />
											Open Directory
										</button>
										<button
											className="w-full px-3 py-2 text-sm text-left hover:bg-muted text-destructive flex items-center gap-2"
											onClick={(e) => {
												e.preventDefault();
												e.stopPropagation();
												setShowMenu(false);
												onDelete();
											}}
										>
											<Trash2 className="w-4 h-4" />
											Delete
										</button>
									</div>
								</div>
							</>
						)}
					</div>
				</div>
			</div>

			{/* Stats */}
			<div className="p-4 grid grid-cols-3 gap-4 text-center">
				<div>
					<p className="data-label mb-1">Sessions</p>
					<p className="text-lg font-semibold font-mono">{stats.sessions}</p>
				</div>
				<div>
					<p className="data-label mb-1">Active</p>
					<p
						className={cn(
							'text-lg font-semibold font-mono',
							stats.activeSessions > 0 && 'text-status-active',
						)}
					>
						{stats.activeSessions}
					</p>
				</div>
				<div>
					<p className="data-label mb-1">Bindings</p>
					<p className="text-lg font-semibold font-mono">{stats.bindings}</p>
				</div>
			</div>

			{/* Footer */}
			<div className="px-4 py-3 bg-muted/20 border-t border-border flex items-center justify-between text-xs">
				<div className="flex items-center gap-3">
					<span className="text-muted-foreground">Backend:</span>
					<span className="font-mono">{project.sessionBackend?.kind || 'default'}</span>
				</div>
				<div className="flex items-center gap-3">
					<span className="text-muted-foreground">Policy:</span>
					<span
						className={cn(
							'font-mono',
							project.permissionPolicy?.alwaysAllowTools?.includes('*') && 'text-status-healthy',
							project.permissionPolicy?.alwaysAllowTools &&
								project.permissionPolicy.alwaysAllowTools.length === 0 &&
								'text-status-warning',
						)}
					>
						{project.permissionPolicy?.alwaysAllowTools?.includes('*')
							? 'allow-all'
							: project.permissionPolicy?.alwaysAllowTools &&
									project.permissionPolicy.alwaysAllowTools.length > 0
								? 'custom'
								: 'ask'}
					</span>
				</div>
			</div>
		</Link>
	);
}

interface CreateProjectModalProps {
	onClose: () => void;
	onSuccess: () => void;
}

function CreateProjectModal({ onClose, onSuccess }: CreateProjectModalProps) {
	const [rootDir, setRootDir] = useState('');
	const [projectId, setProjectId] = useState('');
	const [backend, setBackend] = useState<SessionBackendKind>('asp');
	const [harness, setHarness] = useState('');
	const [model, setModel] = useState('');
	const [aspTarget, setAspTarget] = useState('dev');
	const [policyMode, setPolicyMode] = useState<'allow-all' | 'ask' | 'custom'>('allow-all');
	const [allowTools, setAllowTools] = useState('');
	const [playbackRecordingId, setPlaybackRecordingId] = useState('');
	const toast = useToast();

	const { mutate, isLoading, error } = useApiMutation(createProject);
	const { data: capabilities } = useApiQuery(
		['harness-capabilities'],
		() => getHarnessCapabilities(),
		{ enabled: backend === 'asp' },
	);

	const derivedProjectId = rootDir.split('/').filter(Boolean).pop() || '';
	const effectiveProjectId = projectId || derivedProjectId;

	useEffect(() => {
		if (backend !== 'asp') return;
		if (harness) return;
		const defaultHarness = capabilities?.harnesses?.[0]?.id;
		if (defaultHarness) {
			setHarness(defaultHarness);
		}
	}, [backend, capabilities, harness]);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!rootDir || !effectiveProjectId) return;

		try {
			if (backend === 'asp' && !harness) {
				toast.error('Harness is required for ASP sessions');
				return;
			}
			if (backend === 'asp' && !aspTarget.trim()) {
				toast.error('ASP target is required for ASP sessions');
				return;
			}
			if (backend === 'playback' && !playbackRecordingId) {
				toast.error('Recording ID is required for playback sessions');
				return;
			}
			const parsedTools = allowTools
				.split(/[\n,]/)
				.map((tool) => tool.trim())
				.filter(Boolean);
			const permissionPolicy =
				policyMode === 'allow-all'
					? { alwaysAllowTools: ['*'] }
					: policyMode === 'ask'
						? { alwaysAllowTools: [] }
						: { alwaysAllowTools: parsedTools };

			const harnessSpec = capabilities?.harnesses?.find((entry) => entry.id === harness);
			if (backend === 'asp' && capabilities && !harnessSpec) {
				toast.error('Selected harness is not supported by this ASP instance');
				return;
			}
			if (backend === 'asp' && model && harnessSpec && !harnessSpec.models.includes(model)) {
				toast.error('Selected model is not supported by the chosen harness');
				return;
			}

			const sessionBackend =
				backend === 'asp'
					? {
							kind: 'asp' as const,
							harness,
							model: model || undefined,
							aspTarget: aspTarget.trim(),
						}
					: backend === 'mock'
						? { kind: 'mock' as const }
						: { kind: 'playback' as const, recordingId: playbackRecordingId };

			await mutate({
				projectId: effectiveProjectId,
				rootDir,
				sessionBackend,
				permissionPolicy,
			});
			onSuccess();
		} catch (err) {
			toast.error('Failed to create project', err instanceof Error ? err.message : 'Unknown error');
		}
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
				<form onSubmit={handleSubmit}>
					<div className="p-6 border-b border-border">
						<h2 className="text-lg font-semibold">Create Project</h2>
						<p className="text-sm text-muted-foreground mt-1">
							Add a new project to the control plane
						</p>
					</div>

					<div className="p-6 space-y-4">
						{/* Root Directory */}
						<div>
							<label className="block text-sm font-medium mb-2">Root Directory</label>
							<input
								type="text"
								value={rootDir}
								onChange={(e) => setRootDir(e.target.value)}
								placeholder="/path/to/project"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>

						{/* Project ID */}
						<div>
							<label className="block text-sm font-medium mb-2">Project ID</label>
							<input
								type="text"
								value={projectId || derivedProjectId}
								onChange={(e) => setProjectId(e.target.value)}
								placeholder="my-project"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
							<p className="text-xs text-muted-foreground mt-1">
								Auto-derived from directory name if left empty
							</p>
						</div>

						{/* Session Backend */}
						<div>
							<label className="block text-sm font-medium mb-2">Session Backend</label>
							<div className="grid grid-cols-1 md:grid-cols-2 gap-3">
								{[
									{
										value: 'asp',
										label: 'asp',
										description: 'Agent Spaces (harness + model)',
									},
									{ value: 'mock', label: 'mock', description: 'Synthetic sessions' },
									{
										value: 'playback',
										label: 'playback',
										description: 'Replay recordings',
									},
								].map((option) => (
									<label
										key={option.value}
										className={cn(
											'px-4 py-3 rounded-md border cursor-pointer transition-colors',
											backend === option.value
												? 'border-primary bg-primary/5'
												: 'border-border hover:border-muted-foreground',
										)}
									>
										<input
											type="radio"
											name="backend"
											value={option.value}
											checked={backend === option.value}
											onChange={() => setBackend(option.value as SessionBackendKind)}
											className="sr-only"
										/>
										<span className="block font-mono text-sm">{option.label}</span>
										<span className="block text-xs text-muted-foreground mt-1">
											{option.description}
										</span>
									</label>
								))}
							</div>
						</div>

						{backend === 'asp' && (
							<div className="space-y-4">
								<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
									<div>
										<label className="block text-sm font-medium mb-2">Harness</label>
										<input
											type="text"
											list="asp-harness-create"
											value={harness}
											onChange={(e) => setHarness(e.target.value)}
											placeholder="agent-sdk"
											className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
										/>
										{capabilities?.harnesses?.length ? (
											<datalist id="asp-harness-create">
												{capabilities.harnesses.map((entry) => (
													<option key={entry.id} value={entry.id} />
												))}
											</datalist>
										) : null}
										{capabilities &&
											harness &&
											!capabilities.harnesses.some((entry) => entry.id === harness) && (
												<p className="text-xs text-status-error mt-1">
													Harness not available on this ASP instance.
												</p>
											)}
									</div>
									<div>
										<label className="block text-sm font-medium mb-2">ASP Target</label>
										<input
											type="text"
											value={aspTarget}
											onChange={(e) => setAspTarget(e.target.value)}
											placeholder="dev"
											className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
										/>
									</div>
									<div>
										<label className="block text-sm font-medium mb-2">Model</label>
										<input
											type="text"
											list="asp-model-create"
											value={model}
											onChange={(e) => setModel(e.target.value)}
											placeholder="opus"
											className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
										/>
										{capabilities?.harnesses ? (
											<datalist id="asp-model-create">
												{capabilities.harnesses
													.find((entry) => entry.id === harness)
													?.models.map((entry) => <option key={entry} value={entry} />) ?? null}
											</datalist>
										) : null}
										{capabilities &&
											model &&
											capabilities.harnesses
												.find((entry) => entry.id === harness)
												?.models.includes(model) === false && (
												<p className="text-xs text-status-error mt-1">
													Model not supported for this harness.
												</p>
											)}
									</div>
								</div>
								<p className="text-xs text-muted-foreground">
									Harness picks the ASP runtime; model must be supported by the selected harness.
								</p>
							</div>
						)}

						{backend === 'playback' && (
							<div>
								<label className="block text-sm font-medium mb-2">Playback Recording ID</label>
								<input
									type="text"
									value={playbackRecordingId}
									onChange={(e) => setPlaybackRecordingId(e.target.value)}
									placeholder="recording-123"
									className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								/>
							</div>
						)}

						{/* Permission Policy */}
						<div>
							<label className="block text-sm font-medium mb-2">Tool Policy</label>
							<div className="grid grid-cols-1 md:grid-cols-3 gap-2">
								{(['allow-all', 'ask', 'custom'] as const).map((mode) => (
									<button
										key={mode}
										type="button"
										onClick={() => setPolicyMode(mode)}
										className={cn(
											'px-3 py-2 rounded-md border text-xs uppercase tracking-wider transition-colors',
											policyMode === mode
												? 'border-primary bg-primary/10 text-primary'
												: 'border-border text-muted-foreground hover:bg-muted/30',
										)}
									>
										{mode === 'allow-all' ? 'Allow All' : mode === 'ask' ? 'Ask' : 'Custom'}
									</button>
								))}
							</div>
							{policyMode === 'custom' && (
								<div className="mt-3 space-y-2">
									<textarea
										value={allowTools}
										onChange={(e) => setAllowTools(e.target.value)}
										rows={3}
										placeholder="tool-a, tool-b"
										className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono resize-none"
									/>
									<p className="text-xs text-muted-foreground">
										Comma or newline separated allowlist.
									</p>
								</div>
							)}
						</div>

						{error && (
							<div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive">
								{error.message}
							</div>
						)}
					</div>

					<div className="p-6 border-t border-border flex justify-end gap-3">
						<Button type="button" variant="outline" onClick={onClose} disabled={isLoading}>
							Cancel
						</Button>
						<Button type="submit" disabled={!rootDir || !effectiveProjectId || isLoading}>
							{isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
							Create Project
						</Button>
					</div>
				</form>
			</div>
		</div>
	);
}

interface DeleteProjectModalProps {
	project: ProjectConfig;
	onClose: () => void;
	onSuccess: () => void;
}

function DeleteProjectModal({ project, onClose, onSuccess }: DeleteProjectModalProps) {
	const toast = useToast();
	const { mutate, isLoading, error } = useApiMutation(deleteProject);

	const handleDelete = async () => {
		try {
			await mutate(project.projectId);
			onSuccess();
		} catch (err) {
			toast.error('Failed to delete project', err instanceof Error ? err.message : 'Unknown error');
		}
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
				<div className="p-6">
					<div className="flex items-center gap-4 mb-4">
						<div className="p-3 rounded-full bg-destructive/10">
							<Trash2 className="w-6 h-6 text-destructive" />
						</div>
						<div>
							<h2 className="text-lg font-semibold">Delete Project</h2>
							<p className="text-sm text-muted-foreground">This action cannot be undone</p>
						</div>
					</div>

					<div className="rounded-md border border-border bg-muted/20 p-4 mb-4">
						<p className="font-mono text-sm">{project.projectId}</p>
						<p className="text-xs text-muted-foreground mt-1">{project.rootDir}</p>
					</div>

					<p className="text-sm text-muted-foreground">
						Deleting this project will remove its configuration. Sessions and bindings associated
						with this project may be affected.
					</p>

					{error && (
						<div className="mt-4 p-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive">
							{error.message}
						</div>
					)}
				</div>

				<div className="p-6 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose} disabled={isLoading}>
						Cancel
					</Button>
					<Button variant="destructive" onClick={handleDelete} disabled={isLoading}>
						{isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
						Delete Project
					</Button>
				</div>
			</div>
		</div>
	);
}

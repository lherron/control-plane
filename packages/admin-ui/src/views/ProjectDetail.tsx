import { InlineError } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { CardSkeleton, TableSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation, useApiQuery } from '@/hooks';
import { deleteProject, getProjectDetail } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import {
	Activity,
	ArrowLeft,
	Code2,
	FolderKanban,
	Link2,
	Loader2,
	Radio,
	RefreshCw,
	Settings,
	Terminal,
	Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ProjectBindingsTab } from './project-detail/ProjectBindingsTab';
import { ProjectCodeTab } from './project-detail/ProjectCodeTab';
import { ProjectSessionsTab } from './project-detail/ProjectSessionsTab';
import { ProjectSettingsTab } from './project-detail/ProjectSettingsTab';
import { formatRelativeTime, formatTime } from './project-detail/utils';

const POLLING_INTERVAL = 30000;

export function ProjectDetail() {
	const { projectId } = useParams<{ projectId: string }>();
	const navigate = useNavigate();
	const toast = useToast();

	const [activeTab, setActiveTab] = useState<'sessions' | 'bindings' | 'settings' | 'code'>(
		'sessions',
	);
	const [showDeleteModal, setShowDeleteModal] = useState(false);

	const {
		data: space,
		isLoading,
		error,
		refetch,
		isFetching,
	} = useApiQuery(['project-detail', projectId], () => getProjectDetail(projectId!), {
		enabled: !!projectId,
		refetchInterval: POLLING_INTERVAL,
	});

	const { mutate: doDeleteSpace, isPending: isDeleting } = useApiMutation((_: undefined) =>
		deleteProject(projectId!),
	);

	if (!projectId) {
		return (
			<div className="text-center py-12">
				<p className="text-muted-foreground">No space ID provided</p>
				<Button variant="outline" className="mt-4" onClick={() => navigate('/spaces')}>
					Back to Projects
				</Button>
			</div>
		);
	}

	if (isLoading && !space) {
		return (
			<div className="space-y-6">
				<div className="flex items-center gap-4">
					<div className="w-8 h-8 bg-muted/50 rounded animate-pulse" />
					<div className="space-y-2">
						<div className="w-48 h-5 bg-muted/50 rounded animate-pulse" />
						<div className="w-64 h-4 bg-muted/50 rounded animate-pulse" />
					</div>
				</div>
				<div className="grid grid-cols-4 gap-4">
					{[...Array(4)].map((_, i) => (
						<CardSkeleton key={i} />
					))}
				</div>
				<TableSkeleton rows={5} columns={4} />
			</div>
		);
	}

	if (error) {
		return <InlineError title="Failed to load space" message={error.message} onRetry={refetch} />;
	}

	if (!space) {
		return null;
	}

	const totalCodeEntries =
		(space.code?.skills?.length ?? 0) +
		(space.code?.hooks?.length ?? 0) +
		(space.code?.tools?.length ?? 0);

	const handleDelete = async () => {
		try {
			await doDeleteSpace(undefined);
			toast.success('Project deleted');
			navigate('/projects');
		} catch (err) {
			toast.error('Failed to delete space', err instanceof Error ? err.message : undefined);
		}
	};

	return (
		<div className="space-y-6">
			<div className="flex items-start justify-between">
				<div className="flex items-center gap-4">
					<Button variant="ghost" size="icon" asChild>
						<Link to="/projects">
							<ArrowLeft className="w-4 h-4" />
						</Link>
					</Button>
					<div>
						<div className="flex items-center gap-3">
							<FolderKanban className="w-5 h-5 text-primary" />
							<h1 className="text-xl font-semibold font-mono">{space.projectId}</h1>
						</div>
						<p className="text-sm text-muted-foreground mt-1">{space.rootDir}</p>
					</div>
				</div>

				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isFetching && 'animate-spin')} />
						Refresh
					</Button>
					<Button
						variant="outline"
						size="sm"
						className="text-status-error hover:bg-status-error/10"
						onClick={() => setShowDeleteModal(true)}
					>
						<Trash2 className="w-4 h-4 mr-2" />
						Delete
					</Button>
				</div>
			</div>

			<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
				<button
					onClick={() => setActiveTab('sessions')}
					className={cn(
						'rounded-lg border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
						activeTab === 'sessions' ? 'border-primary/50' : 'border-border',
					)}
				>
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Radio className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Sessions</span>
					</div>
					<div className="flex items-baseline gap-2">
						<span className="text-2xl font-bold font-mono">{space.stats.totalSessions}</span>
						{space.stats.activeSessions > 0 && (
							<span className="text-sm text-status-healthy">
								{space.stats.activeSessions} active
							</span>
						)}
					</div>
				</button>

				<button
					onClick={() => setActiveTab('bindings')}
					className={cn(
						'rounded-lg border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
						activeTab === 'bindings' ? 'border-primary/50' : 'border-border',
					)}
				>
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Link2 className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Bindings</span>
					</div>
					<span className="text-2xl font-bold font-mono">{space.stats.totalBindings}</span>
				</button>

				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Terminal className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Backend</span>
					</div>
					<span className="font-mono text-sm">{space.sessionBackend?.kind || 'default'}</span>
				</div>

				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Activity className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Last Activity</span>
					</div>
					<span className="text-sm">
						{space.stats.lastActivity ? formatRelativeTime(space.stats.lastActivity) : '-'}
					</span>
				</div>
			</div>

			<div className="border-b border-border">
				<div className="flex gap-1">
					<button
						onClick={() => setActiveTab('sessions')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'sessions'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						Sessions
						<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
							{space.sessions.length}
						</span>
					</button>
					<button
						onClick={() => setActiveTab('bindings')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'bindings'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						Bindings
						<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
							{space.bindings.length}
						</span>
					</button>
					<button
						onClick={() => setActiveTab('code')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'code'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						<Code2 className="w-4 h-4 inline mr-1" />
						Code
						<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
							{totalCodeEntries}
						</span>
					</button>
					<button
						onClick={() => setActiveTab('settings')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'settings'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						<Settings className="w-4 h-4 inline mr-1" />
						Settings
					</button>
				</div>
			</div>

			{activeTab === 'sessions' && (
				<ProjectSessionsTab sessions={space.sessions} formatRelativeTime={formatRelativeTime} />
			)}

			{activeTab === 'bindings' && (
				<ProjectBindingsTab
					projectId={space.projectId}
					bindings={space.bindings}
					formatTime={formatTime}
					onUpdated={() => refetch()}
				/>
			)}

			{activeTab === 'code' && (
				<ProjectCodeTab projectId={space.projectId} sessionBackend={space.sessionBackend} />
			)}

			{activeTab === 'settings' && (
				<ProjectSettingsTab project={space} onUpdated={() => refetch()} autoEdit />
			)}

			{showDeleteModal && (
				<div className="fixed inset-0 z-50 flex items-center justify-center">
					<div
						className="absolute inset-0 bg-background/80 backdrop-blur-sm"
						onClick={() => setShowDeleteModal(false)}
					/>
					<div className="relative w-full max-w-md rounded-lg border border-status-error/30 bg-card shadow-xl">
						<div className="p-6">
							<h2 className="text-lg font-semibold text-status-error">Delete Project</h2>
							<p className="text-sm text-muted-foreground mt-2">
								Are you sure you want to delete{' '}
								<span className="font-mono text-foreground">{space.projectId}</span>? This action
								cannot be undone.
							</p>
							{space.sessions.length > 0 && (
								<p className="text-sm text-status-warning mt-2">
									This space has {space.sessions.length} session(s) that will be orphaned.
								</p>
							)}
						</div>
						<div className="p-6 border-t border-border flex justify-end gap-3">
							<Button variant="outline" onClick={() => setShowDeleteModal(false)}>
								Cancel
							</Button>
							<Button variant="destructive" onClick={handleDelete} disabled={isDeleting}>
								{isDeleting ? (
									<Loader2 className="w-4 h-4 mr-2 animate-spin" />
								) : (
									<Trash2 className="w-4 h-4 mr-2" />
								)}
								Delete Project
							</Button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

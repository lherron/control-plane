import { Link } from 'react-router-dom';
import {
	FolderKanban,
	Radio,
	Zap,
	Router,
	Link2,
	Plus,
	ArrowRight,
	Activity,
	Clock,
	BarChart3,
	CircleDot,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MetricTile } from '@/components/ui/metric-tile';
import { StatusBadge } from '@/components/ui/status-badge';
import { DashboardSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { getDashboardData, type DashboardData } from '@/lib/api-client';
import type { SessionRecord, ProjectConfig, Run } from '@/types/api';
import { cn } from '@/lib/utils';

// Polling interval for dashboard data (10 seconds)
const POLLING_INTERVAL = 10000;

export function Dashboard() {
	const { data, isLoading, error, refetch } = useApiData<DashboardData>(
		getDashboardData,
		{ pollingInterval: POLLING_INTERVAL }
	);

	if (isLoading && !data) {
		return <DashboardSkeleton />;
	}

	if (error) {
		return (
			<InlineError
				title="Failed to load dashboard"
				message={error.message}
				onRetry={refetch}
			/>
		);
	}

	if (!data) {
		return null;
	}

	const { projects, sessions, recentRuns, metrics } = data;

	return (
		<div className="space-y-6 fade-in">
			{/* Quick Actions Bar */}
			<div className="flex items-center justify-between">
				<div>
					<h1 className="font-display text-xl font-semibold tracking-tight">
						Mission Control
					</h1>
					<p className="text-sm text-muted-foreground mt-0.5">
						Real-time overview of your Rex infrastructure
					</p>
				</div>
				<div className="flex items-center gap-2">
					<Button size="sm" variant="outline" asChild>
						<Link to="/projects?action=create">
							<Plus className="w-4 h-4 mr-2" />
							Add Project
						</Link>
					</Button>
					<Button size="sm" asChild>
						<Link to="/bindings?action=create">
							<Link2 className="w-4 h-4 mr-2" />
							Add Binding
						</Link>
					</Button>
				</div>
			</div>

			{/* Metrics Grid */}
			<div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
				<MetricTile
					label="Projects"
					value={metrics.totalProjects}
					icon={FolderKanban}
					href="/projects"
					status="neutral"
				/>
				<MetricTile
					label="Active Sessions"
					value={metrics.activeSessions}
					icon={Radio}
					href="/sessions?status=active"
					status={metrics.activeSessions > 0 ? 'healthy' : 'neutral'}
				/>
				<MetricTile
					label="Running"
					value={metrics.runningRuns}
					icon={Zap}
					href="/runs?status=running"
					status={metrics.runningRuns > 0 ? 'healthy' : 'neutral'}
				/>
				<MetricTile
					label="Queued"
					value={metrics.queuedRuns}
					icon={Activity}
					href="/runs?status=queued"
					status={metrics.queuedRuns > 0 ? 'warning' : 'neutral'}
				/>
				<MetricTile
					label="Gateways Online"
					value={metrics.onlineGateways}
					icon={Router}
					href="/gateways"
					status={metrics.onlineGateways > 0 ? 'healthy' : 'error'}
				/>
				<MetricTile
					label="Bindings"
					value={metrics.totalBindings}
					icon={Link2}
					href="/bindings"
					status="neutral"
				/>
			</div>

			{/* Main Content Grid */}
			<div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
				{/* Project Health Grid - 2 columns */}
				<div className="lg:col-span-2 space-y-4">
					<SectionCard
						title="Project Health"
						icon={FolderKanban}
						action={
							<Link
								to="/projects"
								className="text-xs text-primary hover:underline flex items-center gap-1"
							>
								View All <ArrowRight className="w-3 h-3" />
							</Link>
						}
					>
						{projects.length === 0 ? (
							<div className="text-center py-8">
								<FolderKanban className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
								<p className="text-sm text-muted-foreground mb-4">
									No projects configured
								</p>
								<Button size="sm" asChild>
									<Link to="/projects?action=create">
										<Plus className="w-4 h-4 mr-2" />
										Create Project
									</Link>
								</Button>
							</div>
						) : (
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
								{projects.map((project) => (
									<ProjectHealthCard
										key={project.projectId}
										project={project}
										sessions={sessions.filter(
											(s) => s.projectId === project.projectId
										)}
									/>
								))}
							</div>
						)}
					</SectionCard>
				</div>

				{/* Quick Stats Sidebar */}
				<div className="space-y-4">
					{/* Quick Stats Card */}
					<SectionCard title="Quick Stats" icon={BarChart3}>
						<div className="space-y-4">
							<StatRow
								label="Samples Analyzed Today"
								value={recentRuns.filter((r) => {
									const today = new Date();
									const runDate = new Date(r.createdAt);
									return (
										runDate.toDateString() === today.toDateString()
									);
								}).length}
								color="primary"
							/>
							<StatRow
								label="Success Rate"
								value={
									recentRuns.length > 0
										? `${Math.round(
												(recentRuns.filter(
													(r) => r.status === 'completed'
												).length /
													recentRuns.length) *
													100
											)}%`
										: 'N/A'
								}
								color="healthy"
							/>
							<StatRow
								label="Avg. Duration"
								value={calculateAvgDuration(recentRuns)}
								color="warning"
							/>
						</div>
					</SectionCard>

					{/* Recent Runs */}
					<SectionCard
						title="Recent Runs"
						icon={Zap}
						action={
							<Link
								to="/runs"
								className="text-xs text-primary hover:underline flex items-center gap-1"
							>
								View All <ArrowRight className="w-3 h-3" />
							</Link>
						}
					>
						{recentRuns.length === 0 ? (
							<div className="text-center py-6">
								<Zap className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
								<p className="text-sm text-muted-foreground">No runs yet</p>
							</div>
						) : (
							<div className="space-y-2">
								{recentRuns.slice(0, 6).map((run) => (
									<RunCard key={run.runId} run={run} />
								))}
								{recentRuns.length > 6 && (
									<Link
										to="/runs"
										className="block text-center text-xs text-primary hover:underline py-2"
									>
										+{recentRuns.length - 6} more runs
									</Link>
								)}
							</div>
						)}
					</SectionCard>
				</div>
			</div>
		</div>
	);
}

interface SectionCardProps {
	title: string;
	icon: React.ComponentType<{ className?: string }>;
	action?: React.ReactNode;
	children: React.ReactNode;
}

function SectionCard({ title, icon: Icon, action, children }: SectionCardProps) {
	return (
		<div className="rounded-lg border border-border bg-card overflow-hidden">
			{/* Header */}
			<div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
				<div className="flex items-center gap-2">
					<CircleDot className="w-2.5 h-2.5 text-primary" />
					<Icon className="w-4 h-4 text-primary" />
					<span className="section-header">{title}</span>
				</div>
				{action}
			</div>

			{/* Content */}
			<div className="p-4">{children}</div>
		</div>
	);
}

interface StatRowProps {
	label: string;
	value: string | number;
	color?: 'primary' | 'healthy' | 'warning' | 'error';
}

function StatRow({ label, value, color = 'primary' }: StatRowProps) {
	const colorStyles = {
		primary: 'text-primary',
		healthy: 'text-status-healthy',
		warning: 'text-status-warning',
		error: 'text-status-error',
	};

	return (
		<div className="rounded-md bg-muted/30 px-4 py-3 text-center">
			<p className={cn('text-2xl font-mono font-semibold', colorStyles[color])}>
				{value}
			</p>
			<p className="data-label mt-1">{label}</p>
		</div>
	);
}

function calculateAvgDuration(runs: Run[]): string {
	const completedRuns = runs.filter(
		(r) => r.status === 'completed' && r.completedAt
	);
	if (completedRuns.length === 0) return 'N/A';

	const totalMs = completedRuns.reduce((acc, run) => {
		const start = new Date(run.createdAt).getTime();
		const end = new Date(run.completedAt!).getTime();
		return acc + (end - start);
	}, 0);

	const avgMs = totalMs / completedRuns.length;
	const avgSec = avgMs / 1000;

	if (avgSec < 60) return `${avgSec.toFixed(1)}s`;
	const avgMin = avgSec / 60;
	return `${avgMin.toFixed(1)}m`;
}

function ProjectHealthCard({
	project,
	sessions,
}: {
	project: ProjectConfig;
	sessions: SessionRecord[];
}) {
	const hasActiveSessions = sessions.some((s) => s.status === 'active');
	const hasErrors = sessions.some((s) => s.status === 'error');
	const status = hasErrors ? 'error' : hasActiveSessions ? 'active' : 'idle';

	return (
		<Link
			to={`/projects/${project.projectId}`}
			className="group block rounded-md border border-border bg-muted/20 p-3 hover:border-primary/40 hover:bg-accent/30 transition-all"
		>
			<div className="flex items-center justify-between mb-2">
				<span className="font-mono text-sm font-medium group-hover:text-primary transition-colors">
					{project.projectId}
				</span>
				<StatusBadge status={status} showDot size="sm" />
			</div>
			<p className="text-xs text-muted-foreground truncate mb-2">
				{project.rootDir}
			</p>
			<div className="flex items-center gap-3 text-[10px] text-muted-foreground uppercase tracking-wider">
				<span className="flex items-center gap-1">
					<Radio className="w-3 h-3" />
					{sessions.length} sessions
				</span>
				<span className="flex items-center gap-1">
					<Activity className="w-3 h-3" />
					{project.sessionBackend?.kind || 'default'}
				</span>
			</div>
		</Link>
	);
}

function RunCard({ run }: { run: Run }) {
	const formatRelativeTime = (timestamp: string | number) => {
		const date = new Date(timestamp);
		const now = new Date();
		const diffMs = now.getTime() - date.getTime();
		const diffMins = Math.floor(diffMs / 60000);
		const diffHours = Math.floor(diffMins / 60);

		if (diffMins < 1) return 'just now';
		if (diffMins < 60) return `${diffMins}m ago`;
		if (diffHours < 24) return `${diffHours}h ago`;
		return date.toLocaleDateString();
	};

	return (
		<Link
			to={`/runs/${run.runId}`}
			className="group block rounded-md border border-border bg-muted/20 p-3 hover:border-primary/40 hover:bg-accent/30 transition-all"
		>
			<div className="flex items-center justify-between mb-1">
				<span className="text-sm line-clamp-1 group-hover:text-primary transition-colors">
					{run.inputPreview || run.ui?.title || 'Untitled run'}
				</span>
				<StatusBadge
					status={run.status}
					pulse={run.status === 'running'}
					size="sm"
				/>
			</div>
			<div className="flex items-center gap-2 text-[10px] text-muted-foreground uppercase tracking-wider">
				<span className="font-mono text-primary normal-case">
					{run.projectId}
				</span>
				<span>·</span>
				<span className="flex items-center gap-1">
					<Clock className="w-3 h-3" />
					{formatRelativeTime(run.createdAt)}
				</span>
			</div>
		</Link>
	);
}

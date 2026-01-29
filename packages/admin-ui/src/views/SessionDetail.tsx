import { InlineError } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { CardSkeleton, TableSkeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { useApiQuery, useSessionEvents } from '@/hooks';
import { getProject, getSessionDetail } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { ProjectConfig, SessionDetail as SessionDetailType } from '@/types/api';
import {
	Activity,
	ArrowLeft,
	Clock,
	Cpu,
	Hash,
	Monitor,
	Radio,
	RefreshCw,
	Terminal,
	Wifi,
	WifiOff,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SessionControlTab } from './session-detail/SessionControlTab';
import { SessionEventsTab } from './session-detail/SessionEventsTab';
import { SessionRunsTab } from './session-detail/SessionRunsTab';
import { formatRelativeTime, formatTime } from './session-detail/utils';

const POLLING_INTERVAL = 30000;

export function SessionDetail() {
	const { sessionId } = useParams<{ sessionId: string }>();
	const navigate = useNavigate();
	const [activeTab, setActiveTab] = useState<'events' | 'runs' | 'control'>('runs');

	const {
		data: session,
		isLoading,
		error,
		refetch,
		isFetching,
	} = useApiQuery<SessionDetailType>(
		['session-detail', sessionId],
		() => getSessionDetail(sessionId!),
		{
			enabled: !!sessionId,
			refetchInterval: POLLING_INTERVAL,
		},
	);

	const { data: projectConfig, refetch: refetchProject } = useApiQuery<ProjectConfig>(
		['project-config', session?.projectId],
		() => getProject(session?.projectId || ''),
		{ enabled: !!session?.projectId },
	);

	const {
		events,
		isConnected,
		isConnecting,
		error: sseError,
		clearEvents,
	} = useSessionEvents(sessionId || null, { enabled: session?.status === 'active' });

	if (!sessionId) {
		return (
			<div className="text-center py-12">
				<p className="text-muted-foreground">No session ID provided</p>
				<Button variant="outline" className="mt-4" onClick={() => navigate('/sessions')}>
					Back to Sessions
				</Button>
			</div>
		);
	}

	if (isLoading && !session) {
		return (
			<div className="space-y-6">
				<div className="flex items-center gap-4">
					<div className="w-8 h-8 bg-muted/50 rounded animate-pulse" />
					<div className="space-y-2">
						<div className="w-48 h-5 bg-muted/50 rounded animate-pulse" />
						<div className="w-32 h-4 bg-muted/50 rounded animate-pulse" />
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
		return <InlineError title="Failed to load session" message={error.message} onRetry={refetch} />;
	}

	if (!session) {
		return null;
	}

	return (
		<div className="space-y-6">
			<div className="flex items-start justify-between">
				<div className="flex items-center gap-4">
					<Button variant="ghost" size="icon" asChild>
						<Link to="/sessions">
							<ArrowLeft className="w-4 h-4" />
						</Link>
					</Button>
					<div>
						<div className="flex items-center gap-3">
							<h1 className="text-xl font-semibold">{session.name || session.sessionId}</h1>
							<StatusBadge status={session.status} pulse={session.status === 'active'} />
						</div>
						<p className="text-sm font-mono text-muted-foreground mt-1">{session.sessionId}</p>
					</div>
				</div>

				<div className="flex items-center gap-2">
					{session.status === 'active' && (
						<div
							className={cn(
								'flex items-center gap-1.5 px-2 py-1 rounded text-xs',
								isConnected && 'bg-status-healthy/10 text-status-healthy',
								!isConnected && !isConnecting && 'bg-status-error/10 text-status-error',
								isConnecting && 'bg-status-warning/10 text-status-warning',
							)}
						>
							{isConnecting ? (
								<Wifi className="w-3 h-3 animate-pulse" />
							) : isConnected ? (
								<Wifi className="w-3 h-3" />
							) : (
								<WifiOff className="w-3 h-3" />
							)}
							<span>Live events</span>
						</div>
					)}
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isFetching && 'animate-spin')} />
						Refresh
					</Button>
				</div>
			</div>

			<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Radio className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Runs</span>
					</div>
					<span className="text-2xl font-bold font-mono">{session.runs.length}</span>
				</div>

				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Terminal className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Backend</span>
					</div>
					<span className="font-mono text-sm">{session.backendKind}</span>
					<div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
						<Hash className="w-3 h-3" />
						<span className="uppercase tracking-wider">Harness</span>
					</div>
					<div className="mt-1 text-xs text-muted-foreground">
						<span className="font-mono">{session.harness?.provider || 'unknown'}</span>
						{session.harness?.continuationKey && (
							<span className="ml-2 text-green-500">● resumed</span>
						)}
					</div>
				</div>

				{/* Runtime Bindings (CP-5e) */}
				{session.active && (
					<div className="rounded-lg border border-border bg-card p-4">
						<div className="flex items-center gap-2 text-muted-foreground mb-2">
							<Cpu className="w-4 h-4" />
							<span className="text-xs uppercase tracking-wider">Runtime</span>
						</div>
						<div className="space-y-1.5 text-xs">
							{session.active.harnessProcessId && (
								<div className="flex items-center gap-2">
									<Activity className="w-3 h-3 text-green-400" />
									<span className="text-muted-foreground">Process:</span>
									<span className="font-mono text-green-400">
										{session.active.harnessProcessId.slice(0, 8)}
									</span>
								</div>
							)}
							{session.active.tmuxPane && (
								<div className="flex items-center gap-2">
									<Terminal className="w-3 h-3 text-blue-400" />
									<span className="text-muted-foreground">Tmux:</span>
									<span className="font-mono text-blue-400">{session.active.tmuxPane.paneId}</span>
								</div>
							)}
							{session.active.ghosttySurfaceId && (
								<div className="flex items-center gap-2">
									<Monitor className="w-3 h-3 text-purple-400" />
									<span className="text-muted-foreground">Surface:</span>
									<span className="font-mono text-purple-400">
										{session.active.ghosttySurfaceId.slice(0, 8)}
									</span>
								</div>
							)}
							{!session.active.harnessProcessId &&
								!session.active.tmuxPane &&
								!session.active.ghosttySurfaceId && (
									<span className="text-muted-foreground italic">No active bindings</span>
								)}
						</div>
					</div>
				)}

				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Clock className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Created</span>
					</div>
					<span className="text-sm">{formatTime(session.createdAt)}</span>
				</div>

				<div className="rounded-lg border border-border bg-card p-4">
					<div className="flex items-center gap-2 text-muted-foreground mb-2">
						<Activity className="w-4 h-4" />
						<span className="text-xs uppercase tracking-wider">Last Activity</span>
					</div>
					<span className="text-sm">{formatRelativeTime(session.lastActivityAt)}</span>
				</div>
			</div>

			{session.gatewayMeta && (
				<div className="rounded-lg border border-border bg-card p-4">
					<h3 className="text-sm font-medium mb-3">Gateway Connection</h3>
					<div className="flex items-center gap-6 text-sm">
						<div>
							<span className="text-muted-foreground">Gateway:</span>{' '}
							<span className="font-mono">{session.gatewayMeta.gatewayId}</span>
						</div>
						<div>
							<span className="text-muted-foreground">Kind:</span>{' '}
							<span
								className={cn(
									'px-2 py-0.5 rounded text-xs font-medium',
									session.gatewayMeta.gatewayKind === 'discord' &&
										'bg-indigo-500/10 text-indigo-400',
									session.gatewayMeta.gatewayKind === 'terminal' &&
										'bg-green-500/10 text-green-400',
								)}
							>
								{session.gatewayMeta.gatewayKind}
							</span>
						</div>
						{session.gatewayMeta.channelName && (
							<div>
								<span className="text-muted-foreground">Channel:</span>{' '}
								<span>{session.gatewayMeta.channelName}</span>
							</div>
						)}
					</div>
				</div>
			)}

			<div className="border-b border-border">
				<div className="flex gap-1">
					<button
						onClick={() => setActiveTab('runs')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'runs'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						Runs
						{session.runs.length > 0 && (
							<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
								{session.runs.length}
							</span>
						)}
					</button>
					<button
						onClick={() => setActiveTab('events')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'events'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						Events
						{events.length > 0 && (
							<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-primary/10 text-primary">
								{events.length}
							</span>
						)}
					</button>
					<button
						onClick={() => setActiveTab('control')}
						className={cn(
							'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
							activeTab === 'control'
								? 'border-primary text-foreground'
								: 'border-transparent text-muted-foreground hover:text-foreground',
						)}
					>
						Control
						<span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
							5
						</span>
					</button>
				</div>
			</div>

			{activeTab === 'events' && (
				<SessionEventsTab
					session={session}
					events={events}
					sseError={sseError}
					onClearEvents={clearEvents}
				/>
			)}

			{activeTab === 'runs' && (
				<SessionRunsTab runs={session.runs} formatRelativeTime={formatRelativeTime} />
			)}

			{activeTab === 'control' && (
				<SessionControlTab
					sessionId={session.sessionId}
					projectConfig={projectConfig}
					onProjectUpdated={() => refetchProject()}
				/>
			)}
		</div>
	);
}

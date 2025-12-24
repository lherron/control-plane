import { useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Radio,
  Clock,
  Activity,
  Terminal,
  MessageSquare,
  Wrench,
  AlertTriangle,
  Brain,
  Play,
  CheckCircle,
  RefreshCw,
  Wifi,
  WifiOff,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, type Column } from '@/components/ui/data-table';
import { CardSkeleton, TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useSessionEvents } from '@/hooks';
import { getSessionDetail } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { Run, SessionEvent, SessionEventType } from '@/types/api';

// Polling interval for session data (30 seconds)
const POLLING_INTERVAL = 30000;

export function SessionDetail() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'events' | 'runs'>('runs');

  // Fetch session details
  const { data: session, isLoading, error, refetch, isRefetching } = useApiData(
    () => getSessionDetail(sessionId!),
    { pollingInterval: POLLING_INTERVAL, immediate: !!sessionId }
  );

  // SSE connection for real-time events
  const {
    events,
    isConnected,
    isConnecting,
    error: sseError,
    clearEvents,
  } = useSessionEvents(sessionId || null, { enabled: session?.status === 'active' });

  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const formatRelativeTime = (timestamp: string) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);

    if (diffSecs < 60) return `${diffSecs}s ago`;
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return formatTime(timestamp);
  };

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
    return (
      <InlineError
        title="Failed to load session"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  if (!session) {
    return null;
  }

  const runColumns: Column<Run>[] = [
    {
      key: 'inputPreview',
      header: 'Prompt',
      render: (run) => (
        <Link
          to={`/runs/${run.runId}`}
          className="text-sm hover:text-primary transition-colors line-clamp-2"
        >
          {run.inputPreview || run.ui?.title || 'Untitled run'}
        </Link>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (run) => (
        <StatusBadge status={run.status} pulse={run.status === 'running'} />
      ),
    },
    {
      key: 'createdAt',
      header: 'Started',
      render: (run) => (
        <span className="text-xs text-muted-foreground">{formatRelativeTime(String(run.createdAt))}</span>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      render: (run) => {
        if (!run.completedAt) return <span className="text-xs text-muted-foreground">—</span>;
        const durationMs = new Date(run.completedAt).getTime() - new Date(run.createdAt).getTime();
        const durationSecs = Math.floor(durationMs / 1000);
        return <span className="text-xs font-mono">{durationSecs}s</span>;
      },
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" asChild>
            <Link to="/sessions">
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-semibold">
                {session.name || session.sessionId}
              </h1>
              <StatusBadge status={session.status} pulse={session.status === 'active'} />
            </div>
            <p className="text-sm font-mono text-muted-foreground mt-1">{session.sessionId}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* SSE Connection Status */}
          {session.status === 'active' && (
            <div className={cn(
              'flex items-center gap-1.5 px-2 py-1 rounded text-xs',
              isConnected && 'bg-status-healthy/10 text-status-healthy',
              isConnecting && 'bg-muted text-muted-foreground',
              !isConnected && !isConnecting && 'bg-status-error/10 text-status-error'
            )}>
              {isConnected && <Wifi className="w-3 h-3" />}
              {isConnecting && <Loader2 className="w-3 h-3 animate-spin" />}
              {!isConnected && !isConnecting && <WifiOff className="w-3 h-3" />}
              <span>{isConnected ? 'Live' : isConnecting ? 'Connecting...' : 'Disconnected'}</span>
            </div>
          )}

          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Metadata Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Radio className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Project</span>
          </div>
          <Link
            to={`/projects/${session.projectId}`}
            className="font-mono text-sm text-primary hover:underline"
          >
            {session.projectId}
          </Link>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Terminal className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Backend</span>
          </div>
          <span className="font-mono text-sm">{session.backendKind}</span>
        </div>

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

      {/* Gateway Info */}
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
              <span className={cn(
                'px-2 py-0.5 rounded text-xs font-medium',
                session.gatewayMeta.gatewayKind === 'discord' && 'bg-indigo-500/10 text-indigo-400',
                session.gatewayMeta.gatewayKind === 'terminal' && 'bg-green-500/10 text-green-400'
              )}>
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

      {/* Tabs */}
      <div className="border-b border-border">
        <div className="flex gap-1">
          <button
            onClick={() => setActiveTab('runs')}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'runs'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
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
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            Events
            {events.length > 0 && (
              <span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-primary/10 text-primary">
                {events.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'events' && (
        <div className="space-y-4">
          {/* Events Header */}
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {session.status === 'active'
                ? 'Real-time event stream from session'
                : 'Session is not active. Historical events shown below.'}
            </p>
            {events.length > 0 && (
              <Button variant="ghost" size="sm" onClick={clearEvents}>
                Clear Events
              </Button>
            )}
          </div>

          {/* SSE Error */}
          {sseError && session.status === 'active' && (
            <div className="p-3 rounded-lg border border-status-warning/30 bg-status-warning/5 text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-status-warning" />
              <span className="text-muted-foreground">
                Event stream connection issue: {sseError.message}
              </span>
            </div>
          )}

          {/* Events List */}
          {events.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <MessageSquare className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No events yet</h3>
              <p className="text-xs text-muted-foreground">
                {session.status === 'active'
                  ? 'Events will appear here in real-time'
                  : 'No recorded events for this session'}
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-card divide-y divide-border max-h-[600px] overflow-y-auto">
              {events.map((event) => (
                <EventRow key={event.eventId} event={event} />
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'runs' && (
        <div className="space-y-4">
          {session.runs.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <Play className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No runs yet</h3>
              <p className="text-xs text-muted-foreground">
                Agent runs for this session will appear here
              </p>
            </div>
          ) : (
            <DataTable
              columns={runColumns}
              data={session.runs}
              keyExtractor={(r) => r.runId}
            />
          )}
        </div>
      )}
    </div>
  );
}

// Event row component
function EventRow({ event }: { event: SessionEvent }) {
  const getEventIcon = (type: SessionEventType) => {
    switch (type) {
      case 'message':
        return MessageSquare;
      case 'tool_use':
      case 'tool_result':
        return Wrench;
      case 'thinking':
        return Brain;
      case 'error':
        return AlertTriangle;
      case 'run_start':
        return Play;
      case 'run_end':
        return CheckCircle;
      case 'status_change':
        return Activity;
      default:
        return Radio;
    }
  };

  const getEventColor = (type: SessionEventType) => {
    switch (type) {
      case 'error':
        return 'text-status-error bg-status-error/10';
      case 'tool_use':
      case 'tool_result':
        return 'text-primary bg-primary/10';
      case 'thinking':
        return 'text-purple-400 bg-purple-400/10';
      case 'run_start':
        return 'text-status-healthy bg-status-healthy/10';
      case 'run_end':
        return 'text-status-healthy bg-status-healthy/10';
      default:
        return 'text-muted-foreground bg-muted';
    }
  };

  const formatEventTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  };

  const getEventContent = () => {
    const data = event.data;
    switch (data.type) {
      case 'message':
        return (
          <div>
            <span className="text-xs text-muted-foreground capitalize">{data.role}:</span>
            <p className="text-sm mt-0.5 whitespace-pre-wrap">{data.content}</p>
          </div>
        );
      case 'tool_use':
        return (
          <div>
            <span className="font-mono text-xs text-primary">{data.toolName}</span>
            <pre className="text-xs text-muted-foreground mt-1 overflow-x-auto max-w-full">
              {JSON.stringify(data.input, null, 2).slice(0, 200)}
              {JSON.stringify(data.input).length > 200 && '...'}
            </pre>
          </div>
        );
      case 'tool_result':
        return (
          <div>
            <span className="font-mono text-xs">{data.toolName}</span>
            {data.isError && (
              <span className="ml-2 text-xs text-status-error">Error</span>
            )}
          </div>
        );
      case 'thinking':
        return <p className="text-sm text-muted-foreground italic">{data.content}</p>;
      case 'error':
        return (
          <div className="text-status-error">
            <p className="text-sm">{data.message}</p>
            {data.code && <span className="text-xs font-mono">({data.code})</span>}
          </div>
        );
      case 'run_start':
        return (
          <div>
            <span className="text-sm">Run started</span>
            {data.title && <span className="text-muted-foreground ml-2">— {data.title}</span>}
          </div>
        );
      case 'run_end':
        return (
          <div className="flex items-center gap-2">
            <span className="text-sm">Run completed</span>
            <StatusBadge status={data.status} />
          </div>
        );
      case 'status_change':
        return (
          <div className="flex items-center gap-2 text-sm">
            <StatusBadge status={data.from} />
            <ArrowLeft className="w-3 h-3 rotate-180 text-muted-foreground" />
            <StatusBadge status={data.to} />
          </div>
        );
      default:
        return <span className="text-sm text-muted-foreground">Unknown event</span>;
    }
  };

  const Icon = getEventIcon(event.type);

  return (
    <div className="p-3 flex gap-3">
      <div className={cn('p-1.5 rounded shrink-0', getEventColor(event.type))}>
        <Icon className="w-4 h-4" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {event.type.replace('_', ' ')}
          </span>
          <span className="text-xs text-muted-foreground font-mono">
            {formatEventTime(event.timestamp)}
          </span>
        </div>
        {getEventContent()}
      </div>
    </div>
  );
}

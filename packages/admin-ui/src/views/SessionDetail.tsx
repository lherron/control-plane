import { useState, useEffect } from 'react';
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
  FileText,
  Layers,
  Shield,
  Wand2,
  Plus,
  X,
  Save,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, type Column } from '@/components/ui/data-table';
import { CardSkeleton, TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation, useSessionEvents } from '@/hooks';
import { useToast } from '@/contexts/ToastContext';
import {
  getSessionDetail,
  previewSessionPrompt,
  listInjections,
  deleteInjection,
  createInjection,
  listPromptPatches,
  applyPromptPatch,
  deletePromptPatch,
  getProject,
  updateProject,
  getPromptHistory,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type {
  Run,
  SessionEvent,
  SessionEventType,
  PromptContext,
  PromptPatch,
  ProjectConfig,
  PromptPatchResult,
} from '@/types/api';
import { ApiError } from '@/lib/api-client';

// Polling interval for session data (30 seconds)
const POLLING_INTERVAL = 30000;

export function SessionDetail() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'events' | 'runs' | 'control'>('runs');

  // Fetch session details
  const { data: session, isLoading, error, refetch, isRefetching } = useApiData(
    () => getSessionDetail(sessionId!),
    { pollingInterval: POLLING_INTERVAL, immediate: !!sessionId }
  );

  const { data: projectConfig, refetch: refetchProject } = useApiData<ProjectConfig>(
    () => getProject(session?.projectId || ''),
    { immediate: !!session?.projectId }
  );

  // SSE connection for real-time events
  const {
    events,
    isConnected,
    isConnecting,
    error: sseError,
    clearEvents,
  } = useSessionEvents(sessionId || null, { enabled: session?.status === 'active' });

  const formatTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const formatRelativeTime = (timestamp: string | number) => {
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
          <button
            onClick={() => setActiveTab('control')}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'control'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            Control
            <span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
              5
            </span>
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

      {activeTab === 'control' && (
        <div className="space-y-6">
          <PromptPreviewPanel sessionId={session.sessionId} />
          <InjectionsPanel sessionId={session.sessionId} />
          <PromptPatchesPanel sessionId={session.sessionId} />
          <ToolPolicyPanel
            project={projectConfig}
            onUpdated={() => refetchProject()}
          />
          <PromptHistoryPanel sessionId={session.sessionId} />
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

function PromptPreviewPanel({ sessionId }: { sessionId: string }) {
  const [userPrompt, setUserPrompt] = useState('');
  const [preview, setPreview] = useState<PromptContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { mutate: doPreview, isPending } = useApiMutation(
    (payload: { userPrompt?: string }) => previewSessionPrompt(sessionId, payload)
  );

  const handlePreview = async () => {
    try {
      setError(null);
      const result = await doPreview({ userPrompt: userPrompt || undefined });
      if (result) {
        setPreview(result);
      }
    } catch (err) {
      if (err instanceof ApiError && err.isNotFound) {
        setError('Prompt preview not available for this backend.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to preview prompt');
      }
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-muted-foreground">
          <FileText className="w-4 h-4 text-primary" />
          <span className="text-xs uppercase tracking-wider">Prompt Preview</span>
        </div>
        <Button size="sm" onClick={handlePreview} disabled={isPending}>
          {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
          Preview
        </Button>
      </div>

      <textarea
        value={userPrompt}
        onChange={(e) => setUserPrompt(e.target.value)}
        placeholder="Optional user prompt to include in preview..."
        rows={3}
        className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
      />

      {error && (
        <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
          {error}
        </div>
      )}

      {preview && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="rounded-md border border-border bg-muted/30 p-3">
              <div className="text-muted-foreground uppercase tracking-wider">Tokens</div>
              <div className="font-mono text-sm">{preview.tokenEstimate}</div>
            </div>
            <div className="rounded-md border border-border bg-muted/30 p-3">
              <div className="text-muted-foreground uppercase tracking-wider">Model</div>
              <div className="font-mono text-sm">{preview.model.id}</div>
            </div>
            <div className="rounded-md border border-border bg-muted/30 p-3">
              <div className="text-muted-foreground uppercase tracking-wider">Provider</div>
              <div className="font-mono text-sm">{preview.model.provider}</div>
            </div>
            <div className="rounded-md border border-border bg-muted/30 p-3">
              <div className="text-muted-foreground uppercase tracking-wider">Thinking</div>
              <div className="font-mono text-sm">{preview.model.thinkingLevel}</div>
            </div>
          </div>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Composed Prompt
            </summary>
            <pre className="mt-3 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-72 overflow-auto">
              {preview.composedPrompt}
            </pre>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Base Prompt
            </summary>
            <pre className="mt-3 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-64 overflow-auto">
              {preview.basePrompt}
            </pre>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Request Messages
            </summary>
            <div className="mt-3 space-y-3">
              {preview.requestMessages.map((message, idx) => (
                <div key={`${message.role}-${idx}`} className="rounded-md border border-border bg-background/50 p-3">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{message.role}</div>
                  <pre className="mt-2 text-xs whitespace-pre-wrap">{message.content}</pre>
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Context Files ({preview.contextFiles.length})
            </summary>
            <div className="mt-3 space-y-2">
              {preview.contextFiles.map((file) => (
                <details key={file.path} className="rounded-md border border-border bg-background/40 p-2">
                  <summary className="cursor-pointer text-xs font-mono">
                    {file.path} <span className="text-muted-foreground">({file.source})</span>
                  </summary>
                  <pre className="mt-2 text-xs whitespace-pre-wrap">{file.content}</pre>
                </details>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Skills ({preview.skills.length})
            </summary>
            <div className="mt-3 space-y-2 text-xs">
              {preview.skills.map((skill) => (
                <div key={`${skill.name}-${skill.path}`}>
                  <span className="font-mono">{skill.name}</span> — {skill.description}
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Tools ({preview.tools.length})
            </summary>
            <div className="mt-3 space-y-2 text-xs">
              {preview.tools.map((tool) => (
                <div key={tool.name}>
                  <span className="font-mono">{tool.name}</span> — {tool.description}
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Hooks ({preview.hooks.length})
            </summary>
            <div className="mt-3 space-y-2 text-xs">
              {preview.hooks.map((hook) => (
                <div key={hook.path}>
                  <span className="font-mono">{hook.path}</span> · {hook.events.join(', ')}
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Project Code
            </summary>
            <div className="mt-3 space-y-2 text-xs">
              <div className="text-muted-foreground uppercase tracking-wider">Skills</div>
              {preview.projectCode.skills.map((skill) => (
                <div key={skill.codeId}>
                  <span className="font-mono">{skill.name}</span> · {shortHash(skill.contentHash)}
                </div>
              ))}
              <div className="text-muted-foreground uppercase tracking-wider mt-2">Hooks</div>
              {preview.projectCode.hooks.map((hook) => (
                <div key={hook.codeId}>
                  <span className="font-mono">{hook.name}</span> · {shortHash(hook.contentHash)}
                </div>
              ))}
              <div className="text-muted-foreground uppercase tracking-wider mt-2">Tools</div>
              {preview.projectCode.tools.map((tool) => (
                <div key={tool.codeId}>
                  <span className="font-mono">{tool.name}</span> · {shortHash(tool.contentHash)}
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Injections
            </summary>
            <div className="mt-3 space-y-2 text-xs">
              <div className="text-muted-foreground uppercase tracking-wider">Skills</div>
              {preview.injections.skills.map((skill) => (
                <div key={skill.injectionId}>
                  <span className="font-mono">{skill.name}</span> · {shortHash(skill.contentHash)}
                </div>
              ))}
              <div className="text-muted-foreground uppercase tracking-wider mt-2">Hooks</div>
              {preview.injections.hooks.map((hook) => (
                <div key={hook.injectionId}>
                  <span className="font-mono">{hook.name}</span> · {shortHash(hook.contentHash)}
                </div>
              ))}
              <div className="text-muted-foreground uppercase tracking-wider mt-2">Tools</div>
              {preview.injections.tools.map((tool) => (
                <div key={tool.injectionId}>
                  <span className="font-mono">{tool.name}</span> · {shortHash(tool.contentHash)}
                </div>
              ))}
            </div>
          </details>

          <details className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
              Static Overrides
            </summary>
            <div className="mt-3 space-y-2 text-xs text-muted-foreground">
              <div>Mode: {preview.staticOverrides.mode}</div>
              {preview.staticOverrides.systemPrompt && (
                <pre className="mt-2 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-40 overflow-auto">
                  {preview.staticOverrides.systemPrompt}
                </pre>
              )}
              {preview.staticOverrides.appendPrompt && (
                <pre className="mt-2 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-40 overflow-auto">
                  {preview.staticOverrides.appendPrompt}
                </pre>
              )}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

function InjectionsPanel({ sessionId }: { sessionId: string }) {
  const toast = useToast();
  const [showInjectModal, setShowInjectModal] = useState(false);
  const { data: injections, isLoading, error, refetch } = useApiData(
    () => listInjections(sessionId),
    { pollingInterval: 15000, immediate: !!sessionId }
  );
  const { mutate: doDelete } = useApiMutation(
    (injectionId: string) => deleteInjection(sessionId, injectionId)
  );

  const handleDelete = async (injectionId: string) => {
    try {
      await doDelete(injectionId);
      toast.success('Injection removed');
      refetch();
    } catch (err) {
      toast.error('Failed to remove injection', err instanceof Error ? err.message : undefined);
    }
  };

  const showError =
    error instanceof ApiError && error.isNotFound
      ? 'Injections not supported on this backend.'
      : error?.message;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Layers className="w-4 h-4 text-primary" />
          <span className="text-xs uppercase tracking-wider">Active Injections</span>
        </div>
        <Button size="sm" onClick={() => setShowInjectModal(true)}>
          <Plus className="w-4 h-4 mr-2" />
          Inject Code
        </Button>
      </div>

      {showError && (
        <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
          {showError}
        </div>
      )}

      {!showError && (isLoading || !injections) && (
        <div className="text-xs text-muted-foreground">Loading injections...</div>
      )}

      {!showError && injections && injections.length === 0 && (
        <div className="text-xs text-muted-foreground">No active injections.</div>
      )}

      {!showError && injections && injections.length > 0 && (
        <div className="space-y-2">
          {injections.map((entry) => (
            <details key={entry.injectionId} className="rounded-md border border-border bg-muted/20 p-3">
              <summary className="cursor-pointer flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono">{entry.name}</span>
                  <span className="uppercase tracking-wider text-muted-foreground">{entry.kind}</span>
                </div>
                <span className="text-muted-foreground">{entry.scope}</span>
              </summary>
              <div className="mt-3 space-y-2 text-xs text-muted-foreground">
                <div>Actor: {entry.actor}</div>
                {entry.expiresAt && <div>Expires: {new Date(entry.expiresAt).toLocaleString()}</div>}
                <pre className="mt-2 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-48 overflow-auto">
                  {entry.kind === 'skill'
                    ? entry.markdown
                    : entry.kind === 'hook'
                      ? entry.typescript
                      : JSON.stringify({ schema: entry.schema, typescript: entry.typescript }, null, 2)}
                </pre>
                <div className="flex justify-end">
                  <Button variant="outline" size="sm" onClick={() => handleDelete(entry.injectionId)}>
                    Remove
                  </Button>
                </div>
              </div>
            </details>
          ))}
        </div>
      )}

      {showInjectModal && (
        <InjectCodeModal
          sessionId={sessionId}
          onClose={() => setShowInjectModal(false)}
          onSuccess={() => {
            setShowInjectModal(false);
            refetch();
          }}
        />
      )}
    </div>
  );
}

function InjectCodeModal({
  sessionId,
  onClose,
  onSuccess,
}: {
  sessionId: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const toast = useToast();
  const [kind, setKind] = useState<'skill' | 'hook' | 'tool'>('skill');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState('');
  const [schemaText, setSchemaText] = useState('{ "type": "object" }');
  const [typescript, setTypescript] = useState('export default function() {\n\t// TODO\n}\n');
  const [markdown, setMarkdown] = useState('---\nname: new-skill\ndescription: New skill\n---\n\n# New Skill\n');
  const [scope, setScope] = useState<'run' | 'session'>('session');
  const [ttl, setTtl] = useState('');
  const [reason, setReason] = useState('manual injection');

  const { mutate: doInject, isPending } = useApiMutation(
    (payload: Parameters<typeof createInjection>[1]) => createInjection(sessionId, payload)
  );

  const handleSubmit = async () => {
    try {
      if (!name.trim()) {
        toast.error('Name is required');
        return;
      }
      const payload =
        kind === 'skill'
          ? {
              kind: 'skill' as const,
              name,
              description: description || 'Skill',
              markdown,
              scope,
              ttl: ttl ? Number(ttl) : undefined,
              reason,
              actor: 'admin-ui',
            }
          : kind === 'hook'
            ? {
                kind: 'hook' as const,
                name,
                events: events.split(/[,\\n]/).map((v) => v.trim()).filter(Boolean),
                typescript,
                scope,
                ttl: ttl ? Number(ttl) : undefined,
                reason,
                actor: 'admin-ui',
              }
            : {
                kind: 'tool' as const,
                name,
                description: description || 'Tool',
                schema: JSON.parse(schemaText || '{}'),
                typescript,
                scope,
                ttl: ttl ? Number(ttl) : undefined,
                reason,
                actor: 'admin-ui',
              };

      await doInject(payload);
      toast.success('Injection created');
      onSuccess();
    } catch (err) {
      toast.error('Failed to inject code', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Inject Code</h2>
            <p className="text-xs text-muted-foreground mt-1">Session {sessionId}</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(['skill', 'hook', 'tool'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setKind(value)}
                className={cn(
                  'px-3 py-2 rounded-md border text-xs uppercase tracking-wider',
                  kind === value ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                )}
              >
                {value}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Scope</label>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as 'run' | 'session')}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="run">run</option>
                <option value="session">session</option>
              </select>
            </div>
          </div>

          {(kind === 'skill' || kind === 'tool') && (
            <div>
              <label className="block text-sm font-medium mb-2">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          )}

          {kind === 'hook' && (
            <div>
              <label className="block text-sm font-medium mb-2">Events</label>
              <input
                value={events}
                onChange={(e) => setEvents(e.target.value)}
                placeholder="tool_call, tool_result"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          {kind === 'tool' && (
            <div>
              <label className="block text-sm font-medium mb-2">Schema (JSON)</label>
              <textarea
                value={schemaText}
                onChange={(e) => setSchemaText(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium mb-2">{kind === 'skill' ? 'SKILL.md' : 'TypeScript'}</label>
            <textarea
              value={kind === 'skill' ? markdown : typescript}
              onChange={(e) => (kind === 'skill' ? setMarkdown(e.target.value) : setTypescript(e.target.value))}
              rows={10}
              className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">TTL (seconds)</label>
              <input
                value={ttl}
                onChange={(e) => setTtl(e.target.value)}
                placeholder="3600"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Reason</label>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>
        </div>

        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Inject
          </Button>
        </div>
      </div>
    </div>
  );
}

function PromptPatchesPanel({ sessionId }: { sessionId: string }) {
  const toast = useToast();
  const [showModal, setShowModal] = useState(false);
  const { data: patches, isLoading, error, refetch } = useApiData(
    () => listPromptPatches(sessionId),
    { pollingInterval: 15000, immediate: !!sessionId }
  );
  const { mutate: doDelete } = useApiMutation(
    (patchId: string) => deletePromptPatch(sessionId, patchId)
  );

  const handleDelete = async (patchId: string) => {
    try {
      await doDelete(patchId);
      toast.success('Patch removed');
      refetch();
    } catch (err) {
      toast.error('Failed to remove patch', err instanceof Error ? err.message : undefined);
    }
  };

  const showError =
    error instanceof ApiError && error.isNotFound
      ? 'Prompt patches not supported on this backend.'
      : error?.message;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Wand2 className="w-4 h-4 text-primary" />
          <span className="text-xs uppercase tracking-wider">Prompt Patches</span>
        </div>
        <Button size="sm" onClick={() => setShowModal(true)}>
          <Plus className="w-4 h-4 mr-2" />
          Apply Patch
        </Button>
      </div>

      {showError && (
        <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
          {showError}
        </div>
      )}

      {!showError && (isLoading || !patches) && (
        <div className="text-xs text-muted-foreground">Loading patches...</div>
      )}

      {!showError && patches && patches.length === 0 && (
        <div className="text-xs text-muted-foreground">No active patches.</div>
      )}

      {!showError && patches && patches.length > 0 && (
        <div className="space-y-2">
          {patches.map((patch) => (
            <div key={patch.patchId} className="rounded-md border border-border bg-muted/20 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono">{patch.type}</span>
                <span className="text-muted-foreground">{patch.scope}</span>
              </div>
              <div className="text-muted-foreground mt-1">
                Target: {patch.target ?? 'composedPrompt'} · Actor: {patch.actor}
              </div>
              <div className="text-muted-foreground mt-1">Reason: {patch.reason}</div>
              <div className="flex justify-end mt-3">
                <Button variant="outline" size="sm" onClick={() => handleDelete(patch.patchId)}>
                  Remove
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && (
        <ApplyPatchModal
          sessionId={sessionId}
          onClose={() => setShowModal(false)}
          onSuccess={() => {
            setShowModal(false);
            refetch();
          }}
        />
      )}
    </div>
  );
}

function ApplyPatchModal({
  sessionId,
  onClose,
  onSuccess,
}: {
  sessionId: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const toast = useToast();
  const [type, setType] = useState<PromptPatch['type']>('append');
  const [target, setTarget] = useState<PromptPatch['target']>('composedPrompt');
  const [content, setContent] = useState('');
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [section, setSection] = useState('');
  const [scope, setScope] = useState<PromptPatch['scope']>('session');
  const [ttl, setTtl] = useState('');
  const [reason, setReason] = useState('manual patch');
  const [userPrompt, setUserPrompt] = useState('');
  const [preview, setPreview] = useState<PromptPatchResult | null>(null);

  const { mutate: doApply, isPending } = useApiMutation(
    (payload: PromptPatch) => applyPromptPatch(sessionId, payload)
  );

  const handleSubmit = async () => {
    try {
      const payload: PromptPatch = {
        type,
        target,
        content: content || undefined,
        pattern: pattern || undefined,
        replacement: replacement || undefined,
        section: section || undefined,
        scope,
        ttl: ttl ? Number(ttl) : undefined,
        reason,
        actor: 'admin-ui',
        ...(userPrompt ? { userPrompt } : {}),
      };
      const result = await doApply(payload);
      if (result) {
        setPreview(result);
        toast.success('Patch applied');
        onSuccess();
      }
    } catch (err) {
      toast.error('Failed to apply patch', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Apply Prompt Patch</h2>
            <p className="text-xs text-muted-foreground mt-1">Session {sessionId}</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-sm font-medium mb-2">Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as PromptPatch['type'])}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {['append', 'prepend', 'replace', 'section-replace', 'regex'].map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Target</label>
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value as PromptPatch['target'])}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {['basePrompt', 'contextFiles', 'skills', 'composedPrompt', 'userPrompt'].map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Scope</label>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as PromptPatch['scope'])}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="run">run</option>
                <option value="session">session</option>
              </select>
            </div>
          </div>

          {type === 'section-replace' && (
            <div>
              <label className="block text-sm font-medium mb-2">Section</label>
              <input
                value={section}
                onChange={(e) => setSection(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          )}

          {type === 'regex' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-2">Pattern</label>
                <input
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-2">Replacement</label>
                <input
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
            </div>
          )}

          {(type === 'append' || type === 'prepend' || type === 'replace' || type === 'section-replace') && (
            <div>
              <label className="block text-sm font-medium mb-2">Content</label>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">TTL (seconds)</label>
              <input
                value={ttl}
                onChange={(e) => setTtl(e.target.value)}
                placeholder="3600"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Reason</label>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">User Prompt (optional preview)</label>
            <textarea
              value={userPrompt}
              onChange={(e) => setUserPrompt(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>

          {preview && (
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
              <div className="text-muted-foreground uppercase tracking-wider">Token delta</div>
              <div className="font-mono text-sm">{preview.tokenDelta}</div>
            </div>
          )}
        </div>
        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            Apply
          </Button>
        </div>
      </div>
    </div>
  );
}

function ToolPolicyPanel({
  project,
  onUpdated,
}: {
  project?: ProjectConfig | null;
  onUpdated: () => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<'allow-all' | 'ask' | 'custom'>('allow-all');
  const [allowTools, setAllowTools] = useState('');

  const { mutate: doUpdate, isPending } = useApiMutation(
    (payload: { projectId: string; permissionPolicy: ProjectConfig['permissionPolicy'] }) =>
      updateProject(payload.projectId, { permissionPolicy: payload.permissionPolicy })
  );

  useEffect(() => {
    if (!project) return;
    const tools = project.permissionPolicy?.alwaysAllowTools ?? ['*'];
    if (tools.includes('*')) {
      setMode('allow-all');
      setAllowTools('');
    } else if (tools.length === 0) {
      setMode('ask');
      setAllowTools('');
    } else {
      setMode('custom');
      setAllowTools(tools.join(', '));
    }
  }, [project?.permissionPolicy?.alwaysAllowTools, project]);

  const handleSave = async () => {
    if (!project) return;
    const parsedTools = allowTools
      .split(/[\n,]/)
      .map((tool) => tool.trim())
      .filter(Boolean);
    const permissionPolicy =
      mode === 'allow-all'
        ? { alwaysAllowTools: ['*'] }
        : mode === 'ask'
          ? { alwaysAllowTools: [] }
          : { alwaysAllowTools: parsedTools };
    try {
      await doUpdate({ projectId: project.projectId, permissionPolicy });
      toast.success('Tool policy updated');
      onUpdated();
    } catch (err) {
      toast.error('Failed to update policy', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Shield className="w-4 h-4 text-primary" />
        <span className="text-xs uppercase tracking-wider">Tool Policy</span>
      </div>
      {!project ? (
        <div className="text-xs text-muted-foreground">Loading project config...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {(['allow-all', 'ask', 'custom'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                className={cn(
                  'px-3 py-2 rounded-md border text-xs uppercase tracking-wider',
                  mode === value ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                )}
              >
                {value === 'allow-all' ? 'Allow All' : value === 'ask' ? 'Ask' : 'Custom'}
              </button>
            ))}
          </div>
          {mode === 'custom' && (
            <textarea
              value={allowTools}
              onChange={(e) => setAllowTools(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          )}
          <div className="flex justify-end">
            <Button size="sm" onClick={handleSave} disabled={isPending}>
              {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Policy
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function PromptHistoryPanel({ sessionId }: { sessionId: string }) {
  const { data: history, isLoading, error } = useApiData(
    () => getPromptHistory(sessionId),
    { immediate: !!sessionId }
  );

  const showError =
    error instanceof ApiError && error.isNotFound
      ? 'Prompt history not available.'
      : error?.message;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Clock className="w-4 h-4 text-primary" />
        <span className="text-xs uppercase tracking-wider">Prompt History</span>
      </div>

      {showError && (
        <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
          {showError}
        </div>
      )}

      {!showError && (isLoading || !history) && (
        <div className="text-xs text-muted-foreground">Loading prompt history...</div>
      )}

      {!showError && history && history.length === 0 && (
        <div className="text-xs text-muted-foreground">No prompt history recorded.</div>
      )}

      {!showError && history && history.length > 0 && (
        <div className="space-y-2">
          {history.map((entry) => (
            <details key={entry.runId} className="rounded-md border border-border bg-muted/20 p-3">
              <summary className="cursor-pointer text-xs flex items-center justify-between">
                <span className="font-mono">{entry.runId}</span>
                <span className="text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleString()}
                </span>
              </summary>
              <pre className="mt-3 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-64 overflow-auto">
                {entry.composedPrompt}
              </pre>
              {entry.userPrompt && (
                <pre className="mt-3 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-40 overflow-auto">
                  {entry.userPrompt}
                </pre>
              )}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function shortHash(hash: string) {
  if (!hash) return '';
  return hash.length > 12 ? `${hash.slice(0, 8)}…${hash.slice(-4)}` : hash;
}

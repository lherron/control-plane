import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Zap,
  Clock,
  Play,
  CheckCircle,
  XCircle,
  Pause,
  RefreshCw,
  Search,
  Loader2,
  ArrowUpRight,
  Timer,
  StopCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, type Column } from '@/components/ui/data-table';
import { TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { useToast } from '@/contexts/ToastContext';
import { listRuns, cancelRun, listProjects } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { Run } from '@/types/api';
import type { ListRunsOptions } from '@/lib/api-client';

// Polling interval for runs data (5 seconds for active monitoring)
const POLLING_INTERVAL = 5000;

// Filterable status values (subset of run statuses that the API supports for filtering)
type FilterableStatus = NonNullable<ListRunsOptions['status']>;

const statusFilters: { value: FilterableStatus | 'all'; label: string; icon: React.ElementType }[] = [
  { value: 'all', label: 'All', icon: Zap },
  { value: 'queued', label: 'Queued', icon: Clock },
  { value: 'running', label: 'Running', icon: Play },
  { value: 'completed', label: 'Completed', icon: CheckCircle },
  { value: 'failed', label: 'Failed', icon: XCircle },
  { value: 'cancelled', label: 'Cancelled', icon: Pause },
];

export function Runs() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterableStatus | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const toast = useToast();

  // Fetch runs with polling
  const { data: runs, isLoading, error, refetch, isRefetching } = useApiData(
    () => listRuns(statusFilter !== 'all' ? { status: statusFilter } : {}),
    { pollingInterval: POLLING_INTERVAL }
  );

  // Fetch projects for filter dropdown
  const { data: projects } = useApiData(listProjects);

  // Cancel mutation
  const { mutate: doCancelRun, isPending: isCancelling } = useApiMutation(cancelRun);

  const handleCancelRun = async (runId: string) => {
    try {
      await doCancelRun(runId);
      toast.success('Run cancelled');
      refetch();
    } catch (err) {
      toast.error('Failed to cancel run', err instanceof Error ? err.message : undefined);
    }
  };

  const filteredRuns = (runs || []).filter((run) => {
    const matchesSearch =
      run.runId.toLowerCase().includes(searchQuery.toLowerCase()) ||
      run.projectId.toLowerCase().includes(searchQuery.toLowerCase()) ||
      run.ui?.title?.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesProject = projectFilter === 'all' || run.projectId === projectFilter;

    return matchesSearch && matchesProject;
  });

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

  const formatDuration = (start: string | number, end?: string | number) => {
    const startDate = new Date(start);
    const endDate = end ? new Date(end) : new Date();
    const durationMs = endDate.getTime() - startDate.getTime();
    const seconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  };

  // Count runs by status
  const queuedCount = (runs || []).filter((r) => r.status === 'queued').length;
  const runningCount = (runs || []).filter((r) => r.status === 'running').length;

  const columns: Column<Run>[] = [
    {
      key: 'inputPreview',
      header: 'Prompt',
      render: (run) => (
        <div className="project-y-1">
          <Link
            to={`/runs/${run.runId}`}
            className="text-sm hover:text-primary transition-colors line-clamp-2"
          >
            {run.inputPreview || run.ui?.title || 'Untitled run'}
          </Link>
          {run.status === 'running' && (
            <div className="flex items-center gap-1 text-xs text-status-active">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Running</span>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'projectId',
      header: 'Project',
      render: (run) => (
        <Link
          to={`/projects/${run.projectId}`}
          className="font-mono text-xs text-primary hover:underline"
        >
          {run.projectId}
        </Link>
      ),
    },
    {
      key: 'sessionId',
      header: 'Session',
      render: (run) =>
        run.sessionId ? (
          <Link
            to={`/sessions/${run.sessionId}`}
            className="font-mono text-xs text-primary hover:underline flex items-center gap-1"
          >
            {run.sessionId.slice(0, 8)}...
            <ArrowUpRight className="w-3 h-3" />
          </Link>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (run) => <StatusBadge status={run.status} pulse={run.status === 'running'} />,
    },
    {
      key: 'createdAt',
      header: 'Started',
      render: (run) => (
        <span className="text-xs text-muted-foreground">{formatTime(run.createdAt)}</span>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      render: (run) => (
        <div className="flex items-center gap-1 text-xs">
          <Timer className="w-3 h-3 text-muted-foreground" />
          <span className="font-mono">{formatDuration(run.createdAt, run.completedAt)}</span>
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'w-10',
      render: (run) =>
        (run.status === 'queued' || run.status === 'running') ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-status-error"
            onClick={() => handleCancelRun(run.runId)}
            disabled={isCancelling}
          >
            <StopCircle className="w-4 h-4" />
          </Button>
        ) : null,
    },
  ];

  if (isLoading && !runs) {
    return (
      <div className="project-y-6">
        <div className="grid grid-cols-3 gap-4 max-w-md">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-20 bg-muted/50 rounded-lg animate-pulse" />
          ))}
        </div>
        <TableSkeleton rows={8} columns={7} />
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load runs"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="project-y-6">
      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <button
          onClick={() => setStatusFilter(statusFilter === 'queued' ? 'all' : 'queued')}
          className={cn(
            'rounded-lg border p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            statusFilter === 'queued' && 'ring-2 ring-primary/50',
            queuedCount > 0
              ? 'border-status-warning/30 bg-status-warning/5 hover:bg-status-warning/10'
              : 'border-border bg-card'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Clock className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Queued</span>
          </div>
          <span className={cn(
            'text-2xl font-bold font-mono',
            queuedCount > 0 && 'text-status-warning'
          )}>
            {queuedCount}
          </span>
        </button>

        <button
          onClick={() => setStatusFilter(statusFilter === 'running' ? 'all' : 'running')}
          className={cn(
            'rounded-lg border p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            statusFilter === 'running' && 'ring-2 ring-primary/50',
            runningCount > 0
              ? 'border-status-healthy/30 bg-status-healthy/5 hover:bg-status-healthy/10'
              : 'border-border bg-card'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Play className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Running</span>
          </div>
          <div className="flex items-center gap-2">
            <span className={cn(
              'text-2xl font-bold font-mono',
              runningCount > 0 && 'text-status-healthy'
            )}>
              {runningCount}
            </span>
            {runningCount > 0 && (
              <Loader2 className="w-4 h-4 animate-spin text-status-healthy" />
            )}
          </div>
        </button>

        <button
          onClick={() => setStatusFilter(statusFilter === 'completed' ? 'all' : 'completed')}
          className={cn(
            'rounded-lg border border-border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            statusFilter === 'completed' && 'ring-2 ring-primary/50'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <CheckCircle className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Completed</span>
          </div>
          <span className="text-2xl font-bold font-mono">
            {(runs || []).filter((r) => r.status === 'completed').length}
          </span>
        </button>

        <button
          onClick={() => setStatusFilter(statusFilter === 'failed' ? 'all' : 'failed')}
          className={cn(
            'rounded-lg border border-border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            statusFilter === 'failed' && 'ring-2 ring-primary/50'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <XCircle className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Failed</span>
          </div>
          <span className="text-2xl font-bold font-mono text-status-error">
            {(runs || []).filter((r) => r.status === 'failed').length}
          </span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search runs..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-64 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1 p-1 rounded-md bg-muted/30 border border-border">
            {statusFilters.map((filter) => {
              const Icon = filter.icon;
              return (
                <button
                  key={filter.value}
                  onClick={() => setStatusFilter(filter.value)}
                  className={cn(
                    'px-3 py-1.5 text-xs font-medium rounded transition-colors flex items-center gap-1.5',
                    statusFilter === filter.value
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Icon className="w-3 h-3" />
                  {filter.label}
                </button>
              );
            })}
          </div>

          {/* Project Filter */}
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="all">All Projects</option>
            {(projects || []).map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.projectId}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {filteredRuns.length} run{filteredRuns.length !== 1 && 's'}
          </span>
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Runs Table */}
      {filteredRuns.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-12 text-center">
          <Zap className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-medium mb-2">No runs found</h3>
          <p className="text-sm text-muted-foreground">
            {searchQuery || statusFilter !== 'all' || projectFilter !== 'all'
              ? 'Try adjusting your filters'
              : 'Agent runs will appear here when started'}
          </p>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={filteredRuns}
          keyExtractor={(r) => r.runId}
          onRowClick={(run) => navigate(`/runs/${run.runId}`)}
        />
      )}
    </div>
  );
}

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  Radio,
  MoreVertical,
  Clock,
  ArrowUpRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, type Column } from '@/components/ui/data-table';
import { TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { listSessionsWithRunCounts, listProjects } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { SessionRecord, SessionStatus } from '@/types/api';

const statusFilters: { value: SessionStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'idle', label: 'Idle' },
  { value: 'error', label: 'Error' },
  { value: 'archived', label: 'Archived' },
];

export function Sessions() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SessionStatus | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');

  const { data: sessions, isLoading: sessionsLoading, error: sessionsError, refetch } = useApiData(listSessionsWithRunCounts);
  const { data: projects } = useApiData(listProjects);

  const filteredSessions = (sessions || []).filter((session) => {
    const matchesSearch = session.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      session.sessionId.toLowerCase().includes(searchQuery.toLowerCase()) ||
      session.projectId.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus = statusFilter === 'all' || session.status === statusFilter;
    const matchesProject = projectFilter === 'all' || session.projectId === projectFilter;

    return matchesSearch && matchesStatus && matchesProject;
  });

  const formatTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const columns: Column<SessionRecord>[] = [
    {
      key: 'name',
      header: 'Session',
      render: (session) => (
        <div className="space-y-1">
          <Link
            to={`/sessions/${session.sessionId}`}
            className="font-medium hover:text-primary transition-colors flex items-center gap-1"
          >
            {session.name || session.sessionId}
            <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100" />
          </Link>
          <p className="text-xs font-mono text-muted-foreground">{session.sessionId}</p>
        </div>
      ),
    },
    {
      key: 'projectId',
      header: 'Project',
      render: (session) => (
        <Link
          to={`/projects/${session.projectId}`}
          className="font-mono text-xs text-primary hover:underline"
        >
          {session.projectId}
        </Link>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (session) => (
        <StatusBadge
          status={session.status}
          pulse={session.status === 'active'}
        />
      ),
    },
    {
      key: 'runCount',
      header: 'Runs',
      render: (session) => (
        <span className="font-mono text-xs">{session.runCount ?? 0}</span>
      ),
    },
    {
      key: 'backendKind',
      header: 'Backend',
      render: (session) => (
        <span className="font-mono text-xs">{session.backendKind}</span>
      ),
    },
    {
      key: 'gateway',
      header: 'Gateway',
      render: (session) => (
        session.gatewayMeta ? (
          <div className="text-xs">
            <span className="font-mono">{session.gatewayMeta.gatewayId}</span>
            {session.gatewayMeta.channelName && (
              <p className="text-muted-foreground">{session.gatewayMeta.channelName}</p>
            )}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )
      ),
    },
    {
      key: 'lastActivityAt',
      header: 'Last Activity',
      render: (session) => (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock className="w-3 h-3" />
          {formatTime(session.lastActivityAt)}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'w-10',
      render: () => (
        <Button variant="ghost" size="icon" className="h-8 w-8">
          <MoreVertical className="w-4 h-4" />
        </Button>
      ),
    },
  ];

  if (sessionsLoading && !sessions) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-64 h-10 bg-muted/50 rounded-md animate-pulse" />
            <div className="w-48 h-10 bg-muted/50 rounded-md animate-pulse" />
          </div>
        </div>
        <TableSkeleton rows={8} columns={7} />
      </div>
    );
  }

  if (sessionsError) {
    return (
      <InlineError
        title="Failed to load sessions"
        message={sessionsError.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Filters */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search sessions..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-64 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1 p-1 rounded-md bg-muted/30 border border-border">
            {statusFilters.map((filter) => (
              <button
                key={filter.value}
                onClick={() => setStatusFilter(filter.value)}
                className={cn(
                  'px-3 py-1.5 text-xs font-medium rounded transition-colors',
                  statusFilter === filter.value
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>

          {/* Project Filter */}
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="all">All Projects</option>
            {(projects || []).map((p) => (
              <option key={p.projectId} value={p.projectId}>{p.projectId}</option>
            ))}
          </select>
        </div>

        <div className="text-sm text-muted-foreground">
          {filteredSessions.length} session{filteredSessions.length !== 1 && 's'}
        </div>
      </div>

      {/* Sessions Table */}
      {filteredSessions.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-12 text-center">
          <Radio className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-medium mb-2">No sessions found</h3>
          <p className="text-sm text-muted-foreground">
            {searchQuery || statusFilter !== 'all' || projectFilter !== 'all'
              ? 'Try adjusting your filters'
              : 'Sessions will appear here when created'}
          </p>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={filteredSessions}
          keyExtractor={(s) => s.sessionId}
          onRowClick={(session) => navigate(`/sessions/${session.sessionId}`)}
        />
      )}
    </div>
  );
}

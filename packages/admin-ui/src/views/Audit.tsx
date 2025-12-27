import { useState } from 'react';
import { FileSearch, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { listAuditLog, ApiError } from '@/lib/api-client';
import type { AuditLogEntry } from '@/types/api';
import { cn } from '@/lib/utils';

export function Audit() {
  const [projectId, setProjectId] = useState('');
  const { data, isLoading, error, refetch, isRefetching } = useApiData(
    () => listAuditLog(projectId ? { projectId } : {}),
    { immediate: true }
  );

  const showUnavailable = error instanceof ApiError && error.isNotFound;

  const columns: Column<AuditLogEntry>[] = [
    {
      key: 'timestamp',
      header: 'Time',
      className: 'w-36',
      render: (entry) => (
        <span className="text-xs text-muted-foreground">
          {new Date(entry.timestamp).toLocaleString()}
        </span>
      ),
    },
    {
      key: 'kind',
      header: 'Event',
      render: (entry) => (
        <div className="space-y-1">
          <div className="font-mono text-xs">{entry.kind}</div>
          {entry.projectId && <div className="text-[10px] text-muted-foreground">{entry.projectId}</div>}
        </div>
      ),
    },
    {
      key: 'actor',
      header: 'Actor',
      className: 'w-28',
      render: (entry) => <span className="text-xs text-muted-foreground">{entry.actor ?? 'system'}</span>,
    },
    {
      key: 'message',
      header: 'Message',
      render: (entry) => <span className="text-xs text-muted-foreground">{entry.message ?? '—'}</span>,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-muted-foreground">
            <FileSearch className="w-4 h-4 text-primary" />
            <span className="text-xs uppercase tracking-wider">Audit Log</span>
          </div>
          <input
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            placeholder="Filter by projectId"
            className="px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
          />
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
          <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {showUnavailable && (
        <div className="rounded-lg border border-status-warning/30 bg-status-warning/10 p-6 text-sm text-status-warning">
          Audit endpoints are not available yet. This view will show code and policy changes once enabled.
        </div>
      )}

      {!showUnavailable && error && (
        <InlineError title="Failed to load audit log" message={error.message} onRetry={refetch} />
      )}

      {!showUnavailable && !error && (
        <DataTable
          columns={columns}
          data={data || []}
          keyExtractor={(entry) => entry.id}
          emptyMessage={isLoading ? 'Loading audit entries...' : 'No audit entries found.'}
        />
      )}
    </div>
  );
}

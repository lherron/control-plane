import { useState, useEffect } from 'react';
import {
  Server,
  Clock,
  HardDrive,
  GitBranch,
  RefreshCw,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Activity,
  Shield,
  Webhook,
  Database,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CardSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { getServerStatus } from '@/lib/api-client';
import { cn } from '@/lib/utils';

interface HealthCheck {
  name: string;
  status: 'healthy' | 'degraded' | 'unhealthy';
  message: string;
  latency?: number;
  icon: React.ElementType;
}

const mockHealthChecks: HealthCheck[] = [
  { name: 'Control Plane', status: 'healthy', message: 'All systems operational', latency: 12, icon: Server },
  { name: 'Session Backends', status: 'healthy', message: '2 active, 0 failed', latency: 45, icon: Activity },
  { name: 'State Storage', status: 'healthy', message: 'SQLite database responsive', latency: 3, icon: Database },
  { name: 'Gateway Connections', status: 'degraded', message: '3/4 gateways online', latency: 89, icon: Webhook },
  { name: 'Permissions System', status: 'healthy', message: 'No pending requests', latency: 8, icon: Shield },
];

// Polling interval for server status (30 seconds)
const POLLING_INTERVAL = 30000;

export function System() {
  const [serverTime, setServerTime] = useState(new Date());

  // Fetch server status from API
  const { data: serverStatus, isLoading, error, refetch, isRefetching } = useApiData(
    getServerStatus,
    { pollingInterval: POLLING_INTERVAL }
  );

  useEffect(() => {
    const timer = setInterval(() => setServerTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const formatUptime = (seconds: number) => {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${days}d ${hours}h ${minutes}m`;
  };

  const handleRefresh = () => {
    refetch();
  };

  // Health checks are still mock since there's no health check API
  const overallStatus = mockHealthChecks.every((c) => c.status === 'healthy')
    ? 'healthy'
    : mockHealthChecks.some((c) => c.status === 'unhealthy')
      ? 'unhealthy'
      : 'degraded';

  if (isLoading && !serverStatus) {
    return (
      <div className="space-y-6">
        <CardSkeleton />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <CardSkeleton />
          <div className="lg:col-span-2">
            <CardSkeleton />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load system status"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Overall Status */}
      <div className={cn(
        'rounded-lg border p-6 relative overflow-hidden',
        overallStatus === 'healthy' && 'border-status-healthy/30 bg-status-healthy/5',
        overallStatus === 'degraded' && 'border-status-warning/30 bg-status-warning/5',
        overallStatus === 'unhealthy' && 'border-status-error/30 bg-status-error/5'
      )}>
        <div className="grid-pattern absolute inset-0 opacity-20" />
        <div className="relative flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className={cn(
              'p-3 rounded-lg',
              overallStatus === 'healthy' && 'bg-status-healthy/20',
              overallStatus === 'degraded' && 'bg-status-warning/20',
              overallStatus === 'unhealthy' && 'bg-status-error/20'
            )}>
              {overallStatus === 'healthy' && <CheckCircle className="w-8 h-8 text-status-healthy" />}
              {overallStatus === 'degraded' && <AlertTriangle className="w-8 h-8 text-status-warning" />}
              {overallStatus === 'unhealthy' && <XCircle className="w-8 h-8 text-status-error" />}
            </div>
            <div>
              <h2 className="text-xl font-semibold">
                {overallStatus === 'healthy' && 'All Systems Operational'}
                {overallStatus === 'degraded' && 'Partial System Degradation'}
                {overallStatus === 'unhealthy' && 'System Issues Detected'}
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                {mockHealthChecks.filter((c) => c.status === 'healthy').length}/{mockHealthChecks.length} health checks passing
              </p>
            </div>
          </div>

          <Button variant="outline" onClick={handleRefresh} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Server Info */}
        <div className="lg:col-span-1 space-y-4">
          <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Server Information</h3>

          <div className="rounded-lg border border-border bg-card divide-y divide-border">
            {/* Server Time */}
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Clock className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm">Server Time</span>
              </div>
              <span className="font-mono text-sm tabular-nums">
                {serverTime.toLocaleTimeString('en-US', { hour12: false })}
              </span>
            </div>

            {/* Uptime */}
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Activity className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm">Uptime</span>
              </div>
              <span className="font-mono text-sm text-status-healthy">
                {serverStatus?.uptime ? formatUptime(serverStatus.uptime) : '—'}
              </span>
            </div>

            {/* State Directory */}
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <HardDrive className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm">State Dir</span>
              </div>
              <span className="font-mono text-xs text-muted-foreground truncate max-w-[180px]" title={serverStatus?.stateDir}>
                {serverStatus?.stateDir || '—'}
              </span>
            </div>

            {/* Version */}
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <GitBranch className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm">Version</span>
              </div>
              <span className="font-mono text-sm text-primary">
                {serverStatus?.version || '—'}
              </span>
            </div>
          </div>

          {/* Token Info */}
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center gap-2 mb-3">
              <Shield className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm font-medium">Authentication</span>
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Token Status</span>
                <span className="text-status-healthy flex items-center gap-1">
                  <CheckCircle className="w-3 h-3" />
                  Valid
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Token Type</span>
                <span className="font-mono text-xs">x-rex-token</span>
              </div>
            </div>
          </div>
        </div>

        {/* Health Checks */}
        <div className="lg:col-span-2 space-y-4">
          <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Health Checks</h3>

          <div className="space-y-3">
            {mockHealthChecks.map((check) => (
              <div
                key={check.name}
                className={cn(
                  'rounded-lg border p-4 transition-colors',
                  check.status === 'healthy' && 'border-border bg-card hover:border-status-healthy/30',
                  check.status === 'degraded' && 'border-status-warning/30 bg-status-warning/5',
                  check.status === 'unhealthy' && 'border-status-error/30 bg-status-error/5'
                )}
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-3">
                    <div className={cn(
                      'p-2 rounded-md',
                      check.status === 'healthy' && 'bg-status-healthy/10 text-status-healthy',
                      check.status === 'degraded' && 'bg-status-warning/10 text-status-warning',
                      check.status === 'unhealthy' && 'bg-status-error/10 text-status-error'
                    )}>
                      <check.icon className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-medium text-sm">{check.name}</h4>
                      <p className="text-xs text-muted-foreground mt-0.5">{check.message}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {check.latency !== undefined && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {check.latency}ms
                      </span>
                    )}
                    <div className={cn(
                      'flex items-center gap-1.5 text-xs font-medium',
                      check.status === 'healthy' && 'text-status-healthy',
                      check.status === 'degraded' && 'text-status-warning',
                      check.status === 'unhealthy' && 'text-status-error'
                    )}>
                      {check.status === 'healthy' && <CheckCircle className="w-4 h-4" />}
                      {check.status === 'degraded' && <AlertTriangle className="w-4 h-4" />}
                      {check.status === 'unhealthy' && <XCircle className="w-4 h-4" />}
                      <span className="uppercase tracking-wider">{check.status}</span>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Audit Log Placeholder */}
          <div className="mt-6">
            <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground mb-4">Recent Audit Events</h3>
            <div className="rounded-lg border border-border bg-card p-8 text-center">
              <Database className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">
                Audit logging will be available in a future release
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

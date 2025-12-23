import { cn } from '@/lib/utils';
import type { SessionStatus, RunStatus } from '@/types/api';

type Status = SessionStatus | RunStatus | 'online' | 'offline' | 'degraded' | 'healthy' | 'warning' | 'error';

interface StatusBadgeProps {
  status: Status;
  showDot?: boolean;
  pulse?: boolean;
  className?: string;
}

const statusConfig: Record<Status, { label: string; color: string; dotColor: string }> = {
  // Session statuses
  active: { label: 'Active', color: 'text-status-active', dotColor: 'bg-status-active' },
  idle: { label: 'Idle', color: 'text-status-idle', dotColor: 'bg-status-idle' },
  archived: { label: 'Archived', color: 'text-muted-foreground', dotColor: 'bg-muted-foreground' },
  error: { label: 'Error', color: 'text-status-error', dotColor: 'bg-status-error' },

  // Run statuses
  queued: { label: 'Queued', color: 'text-status-warning', dotColor: 'bg-status-warning' },
  injecting: { label: 'Injecting', color: 'text-status-active', dotColor: 'bg-status-active' },
  running: { label: 'Running', color: 'text-status-active', dotColor: 'bg-status-active' },
  awaiting_permission: { label: 'Awaiting', color: 'text-status-warning', dotColor: 'bg-status-warning' },
  completed: { label: 'Completed', color: 'text-status-healthy', dotColor: 'bg-status-healthy' },
  failed: { label: 'Failed', color: 'text-status-error', dotColor: 'bg-status-error' },
  cancelled: { label: 'Cancelled', color: 'text-muted-foreground', dotColor: 'bg-muted-foreground' },

  // Gateway statuses
  online: { label: 'Online', color: 'text-status-healthy', dotColor: 'bg-status-healthy' },
  offline: { label: 'Offline', color: 'text-status-idle', dotColor: 'bg-status-idle' },
  degraded: { label: 'Degraded', color: 'text-status-warning', dotColor: 'bg-status-warning' },

  // Generic
  healthy: { label: 'Healthy', color: 'text-status-healthy', dotColor: 'bg-status-healthy' },
  warning: { label: 'Warning', color: 'text-status-warning', dotColor: 'bg-status-warning' },
};

export function StatusBadge({ status, showDot = true, pulse = false, className }: StatusBadgeProps) {
  const config = statusConfig[status] || { label: status, color: 'text-muted-foreground', dotColor: 'bg-muted-foreground' };

  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', config.color, className)}>
      {showDot && (
        <span className="relative flex h-2 w-2">
          {pulse && (
            <span className={cn('animate-ping absolute inline-flex h-full w-full rounded-full opacity-75', config.dotColor)} />
          )}
          <span className={cn('relative inline-flex rounded-full h-2 w-2', config.dotColor)} />
        </span>
      )}
      <span className="uppercase tracking-wider text-[10px]">{config.label}</span>
    </span>
  );
}

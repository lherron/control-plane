import { cn } from '@/lib/utils';
import {
  Play,
  CheckCircle,
  XCircle,
  Radio,
  Link2,
  type LucideIcon,
} from 'lucide-react';
import type { ActivityItem } from '@/types/api';

interface ActivityCardProps {
  activity: ActivityItem;
  className?: string;
}

const activityConfig: Record<ActivityItem['type'], { icon: LucideIcon; color: string }> = {
  run_started: { icon: Play, color: 'text-status-active' },
  run_completed: { icon: CheckCircle, color: 'text-status-healthy' },
  run_failed: { icon: XCircle, color: 'text-status-error' },
  session_created: { icon: Radio, color: 'text-primary' },
  binding_created: { icon: Link2, color: 'text-chart-4' },
};

function formatRelativeTime(timestamp: string): string {
  const now = new Date();
  const date = new Date(timestamp);
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${diffDays}d ago`;
}

export function ActivityCard({ activity, className }: ActivityCardProps) {
  const config = activityConfig[activity.type];
  const Icon = config.icon;

  return (
    <div className={cn('flex items-start gap-3 p-3 rounded-md hover:bg-muted/20 transition-colors', className)}>
      <div className={cn('p-1.5 rounded-md bg-muted/30', config.color)}>
        <Icon className="w-3.5 h-3.5" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate">{activity.description}</p>
        <div className="flex items-center gap-2 mt-1">
          <span className="text-xs font-mono text-primary">{activity.projectId}</span>
          <span className="text-xs text-muted-foreground">{formatRelativeTime(activity.timestamp)}</span>
        </div>
      </div>
    </div>
  );
}

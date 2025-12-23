import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import type { LucideIcon } from 'lucide-react';

interface MetricTileProps {
  label: string;
  value: number | string;
  icon: LucideIcon;
  href?: string;
  trend?: { value: number; direction: 'up' | 'down' };
  status?: 'healthy' | 'warning' | 'error' | 'neutral';
  className?: string;
}

const statusStyles = {
  healthy: 'border-status-healthy/30 bg-status-healthy/5',
  warning: 'border-status-warning/30 bg-status-warning/5',
  error: 'border-status-error/30 bg-status-error/5',
  neutral: 'border-border bg-card',
};

const iconStatusStyles = {
  healthy: 'text-status-healthy bg-status-healthy/10',
  warning: 'text-status-warning bg-status-warning/10',
  error: 'text-status-error bg-status-error/10',
  neutral: 'text-primary bg-primary/10',
};

export function MetricTile({
  label,
  value,
  icon: Icon,
  href,
  trend,
  status = 'neutral',
  className,
}: MetricTileProps) {
  const content = (
    <>
      {/* Background grid pattern */}
      <div className="absolute inset-0 grid-pattern opacity-30 pointer-events-none" />

      <div className="relative flex items-start justify-between">
        <div className="space-y-2">
          <p className="data-label">{label}</p>
          <p className="data-value-lg font-mono">{value}</p>
          {trend && (
            <p className={cn(
              'text-xs font-medium',
              trend.direction === 'up' ? 'text-status-healthy' : 'text-status-error'
            )}>
              {trend.direction === 'up' ? '+' : '-'}{trend.value}%
            </p>
          )}
        </div>

        <div className={cn('p-2 rounded-md', iconStatusStyles[status])}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
    </>
  );

  const tileClasses = cn(
    'relative overflow-hidden rounded-lg border p-4 transition-all duration-200 hover:border-primary/30',
    statusStyles[status],
    href && 'cursor-pointer',
    className
  );

  if (href) {
    return (
      <Link to={href} className={cn(tileClasses, 'block')}>
        {content}
      </Link>
    );
  }

  return <div className={tileClasses}>{content}</div>;
}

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
	healthy: 'border-status-healthy/20 hover:border-status-healthy/40 hover:bg-status-healthy/5',
	warning: 'border-status-warning/20 hover:border-status-warning/40 hover:bg-status-warning/5',
	error: 'border-status-error/20 hover:border-status-error/40 hover:bg-status-error/5',
	neutral: 'border-border hover:border-primary/30 hover:bg-accent/30',
};

const iconStatusStyles = {
	healthy: 'text-status-healthy',
	warning: 'text-status-warning',
	error: 'text-status-error',
	neutral: 'text-primary',
};

const valueStatusStyles = {
	healthy: 'text-status-healthy',
	warning: 'text-status-warning',
	error: 'text-status-error',
	neutral: 'text-foreground',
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
			{/* Subtle gradient background */}
			<div className="absolute inset-0 bg-gradient-to-br from-card to-card/50 pointer-events-none" />

			{/* Pattern overlay */}
			<div className="absolute inset-0 pattern-dots opacity-30 pointer-events-none" />

			{/* Content */}
			<div className="relative">
				{/* Header row */}
				<div className="flex items-center justify-between mb-4">
					<p className="data-label">{label}</p>
					<div
						className={cn(
							'w-8 h-8 rounded-md flex items-center justify-center',
							'bg-muted/50 transition-colors group-hover:bg-accent/50'
						)}
					>
						<Icon
							className={cn('w-4 h-4 transition-colors', iconStatusStyles[status])}
							strokeWidth={1.5}
						/>
					</div>
				</div>

				{/* Value */}
				<div className="flex items-end justify-between">
					<p className={cn('data-value-lg', valueStatusStyles[status])}>{value}</p>
					{trend && (
						<p
							className={cn(
								'text-xs font-medium mb-1',
								trend.direction === 'up'
									? 'text-status-healthy'
									: 'text-status-error'
							)}
						>
							{trend.direction === 'up' ? '+' : '-'}
							{trend.value}%
						</p>
					)}
				</div>
			</div>
		</>
	);

	const tileClasses = cn(
		'group relative overflow-hidden rounded-lg border bg-card p-4',
		'transition-all duration-200',
		'stat-card',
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

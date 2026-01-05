import { cn } from '@/lib/utils';
import type { RunStatus, SessionStatus } from '@/types/api';

type Status =
	| SessionStatus
	| RunStatus
	| 'online'
	| 'offline'
	| 'degraded'
	| 'healthy'
	| 'warning'
	| 'error';

interface StatusBadgeProps {
	status: Status;
	showDot?: boolean;
	pulse?: boolean;
	size?: 'sm' | 'md';
	className?: string;
}

const statusConfig: Record<
	Status,
	{ label: string; color: string; dotColor: string; bgColor: string }
> = {
	// Session statuses
	active: {
		label: 'Active',
		color: 'text-status-active',
		dotColor: 'bg-status-active',
		bgColor: 'bg-status-active/10',
	},
	idle: {
		label: 'Idle',
		color: 'text-muted-foreground',
		dotColor: 'bg-muted-foreground',
		bgColor: 'bg-muted/50',
	},
	archived: {
		label: 'Archived',
		color: 'text-muted-foreground',
		dotColor: 'bg-muted-foreground',
		bgColor: 'bg-muted/50',
	},
	error: {
		label: 'Error',
		color: 'text-status-error',
		dotColor: 'bg-status-error',
		bgColor: 'bg-status-error/10',
	},

	// Run statuses
	queued: {
		label: 'Queued',
		color: 'text-status-warning',
		dotColor: 'bg-status-warning',
		bgColor: 'bg-status-warning/10',
	},
	injecting: {
		label: 'Injecting',
		color: 'text-status-active',
		dotColor: 'bg-status-active',
		bgColor: 'bg-status-active/10',
	},
	running: {
		label: 'Running',
		color: 'text-status-active',
		dotColor: 'bg-status-active',
		bgColor: 'bg-status-active/10',
	},
	awaiting_permission: {
		label: 'Awaiting',
		color: 'text-status-warning',
		dotColor: 'bg-status-warning',
		bgColor: 'bg-status-warning/10',
	},
	completed: {
		label: 'Completed',
		color: 'text-status-healthy',
		dotColor: 'bg-status-healthy',
		bgColor: 'bg-status-healthy/10',
	},
	failed: {
		label: 'Failed',
		color: 'text-status-error',
		dotColor: 'bg-status-error',
		bgColor: 'bg-status-error/10',
	},
	cancelled: {
		label: 'Cancelled',
		color: 'text-muted-foreground',
		dotColor: 'bg-muted-foreground',
		bgColor: 'bg-muted/50',
	},

	// Gateway statuses
	online: {
		label: 'Online',
		color: 'text-status-healthy',
		dotColor: 'bg-status-healthy',
		bgColor: 'bg-status-healthy/10',
	},
	offline: {
		label: 'Offline',
		color: 'text-muted-foreground',
		dotColor: 'bg-muted-foreground',
		bgColor: 'bg-muted/50',
	},
	degraded: {
		label: 'Degraded',
		color: 'text-status-warning',
		dotColor: 'bg-status-warning',
		bgColor: 'bg-status-warning/10',
	},

	// Generic
	healthy: {
		label: 'Healthy',
		color: 'text-status-healthy',
		dotColor: 'bg-status-healthy',
		bgColor: 'bg-status-healthy/10',
	},
	warning: {
		label: 'Warning',
		color: 'text-status-warning',
		dotColor: 'bg-status-warning',
		bgColor: 'bg-status-warning/10',
	},
};

export function StatusBadge({
	status,
	showDot = true,
	pulse = false,
	size = 'md',
	className,
}: StatusBadgeProps) {
	const config = statusConfig[status] || {
		label: status,
		color: 'text-muted-foreground',
		dotColor: 'bg-muted-foreground',
		bgColor: 'bg-muted/50',
	};

	const sizeStyles = {
		sm: 'px-1.5 py-0.5 text-[9px]',
		md: 'px-2 py-1 text-[10px]',
	};

	const dotSizeStyles = {
		sm: 'h-1.5 w-1.5',
		md: 'h-2 w-2',
	};

	return (
		<span
			className={cn(
				'inline-flex items-center gap-1.5 rounded font-medium',
				'uppercase tracking-[0.1em]',
				sizeStyles[size],
				config.bgColor,
				config.color,
				className,
			)}
		>
			{showDot && (
				<span className={cn('relative flex', dotSizeStyles[size])}>
					{pulse && (
						<span
							className={cn(
								'animate-ping absolute inline-flex h-full w-full rounded-full opacity-75',
								config.dotColor,
							)}
						/>
					)}
					<span
						className={cn(
							'relative inline-flex rounded-full',
							dotSizeStyles[size],
							config.dotColor,
						)}
					/>
				</span>
			)}
			<span>{config.label}</span>
		</span>
	);
}

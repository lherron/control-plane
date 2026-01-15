import { StatusBadge } from '@/components/ui/status-badge';
import { cn } from '@/lib/utils';
import type { SessionEvent, SessionEventType } from '@/types/api';
import {
	Activity,
	AlertTriangle,
	ArrowLeft,
	Brain,
	CheckCircle,
	MessageSquare,
	Play,
	Radio,
	Wrench,
} from 'lucide-react';
import { formatEventTime } from './utils';

interface EventRowProps {
	event: SessionEvent;
}

export function EventRow({ event }: EventRowProps) {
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
						{data.isError && <span className="ml-2 text-xs text-status-error">Error</span>}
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
						{data.title && <span className="text-muted-foreground ml-2">- {data.title}</span>}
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

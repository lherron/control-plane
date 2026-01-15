import { Button } from '@/components/ui/button';
import type { SessionDetail, SessionEvent } from '@/types/api';
import { AlertTriangle, MessageSquare } from 'lucide-react';
import { EventRow } from './EventRow';

interface SessionEventsTabProps {
	session: SessionDetail;
	events: SessionEvent[];
	sseError?: Error | null;
	onClearEvents: () => void;
}

export function SessionEventsTab({
	session,
	events,
	sseError,
	onClearEvents,
}: SessionEventsTabProps) {
	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<p className="text-sm text-muted-foreground">
					{session.status === 'active'
						? 'Real-time event stream from session'
						: 'Session is not active. Historical events shown below.'}
				</p>
				{events.length > 0 && (
					<Button variant="ghost" size="sm" onClick={onClearEvents}>
						Clear Events
					</Button>
				)}
			</div>

			{sseError && session.status === 'active' && (
				<div className="p-3 rounded-lg border border-status-warning/30 bg-status-warning/5 text-sm flex items-center gap-2">
					<AlertTriangle className="w-4 h-4 text-status-warning" />
					<span className="text-muted-foreground">
						Event stream connection issue: {sseError.message}
					</span>
				</div>
			)}

			{events.length === 0 ? (
				<div className="rounded-lg border border-border bg-card p-12 text-center">
					<MessageSquare className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
					<h3 className="text-sm font-medium mb-1">No events yet</h3>
					<p className="text-xs text-muted-foreground">
						{session.status === 'active'
							? 'Events will appear here in real-time'
							: 'No recorded events for this session'}
					</p>
				</div>
			) : (
				<div className="rounded-lg border border-border bg-card divide-y divide-border max-h-[600px] overflow-y-auto">
					{events.map((event) => (
						<EventRow key={event.eventId} event={event} />
					))}
				</div>
			)}
		</div>
	);
}

import { type Column, DataTable } from '@/components/ui/data-table';
import { StatusBadge } from '@/components/ui/status-badge';
import type { SessionRecord } from '@/types/api';
import { ArrowUpRight, Radio } from 'lucide-react';
import { Link } from 'react-router-dom';

interface ProjectSessionsTabProps {
	sessions: SessionRecord[];
	formatRelativeTime: (value: string | number) => string;
}

export function ProjectSessionsTab({ sessions, formatRelativeTime }: ProjectSessionsTabProps) {
	const sessionColumns: Column<SessionRecord>[] = [
		{
			key: 'name',
			header: 'Session',
			render: (session) => (
				<div className="space-y-1">
					<Link
						to={`/sessions/${session.sessionId}`}
						className="group font-medium hover:text-primary transition-colors flex items-center gap-1"
					>
						{session.name || session.sessionId}
						<ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100" />
					</Link>
					<p className="text-xs font-mono text-muted-foreground">{session.sessionId}</p>
				</div>
			),
		},
		{
			key: 'status',
			header: 'Status',
			render: (session) => (
				<StatusBadge status={session.status} pulse={session.status === 'active'} />
			),
		},
		{
			key: 'runCount',
			header: 'Runs',
			render: (session) => <span className="font-mono text-xs">{session.runCount ?? 0}</span>,
		},
		{
			key: 'backendKind',
			header: 'Backend',
			render: (session) => <span className="font-mono text-xs">{session.backendKind}</span>,
		},
		{
			key: 'lastActivityAt',
			header: 'Last Activity',
			render: (session) => (
				<span className="text-xs text-muted-foreground">
					{formatRelativeTime(session.lastActivityAt)}
				</span>
			),
		},
	];

	if (sessions.length === 0) {
		return (
			<div className="rounded-lg border border-border bg-card p-12 text-center">
				<Radio className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
				<h3 className="text-sm font-medium mb-1">No sessions</h3>
				<p className="text-xs text-muted-foreground">
					Sessions will appear here when created for this space
				</p>
			</div>
		);
	}

	return <DataTable columns={sessionColumns} data={sessions} keyExtractor={(s) => s.sessionId} />;
}

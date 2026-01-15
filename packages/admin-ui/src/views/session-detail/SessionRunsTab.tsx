import { type Column, DataTable } from '@/components/ui/data-table';
import { StatusBadge } from '@/components/ui/status-badge';
import type { Run } from '@/types/api';
import { Play } from 'lucide-react';
import { Link } from 'react-router-dom';

interface SessionRunsTabProps {
	runs: Run[];
	formatRelativeTime: (value: string | number) => string;
}

export function SessionRunsTab({ runs, formatRelativeTime }: SessionRunsTabProps) {
	const runColumns: Column<Run>[] = [
		{
			key: 'inputPreview',
			header: 'Prompt',
			render: (run) => (
				<Link
					to={`/runs/${run.runId}`}
					className="text-sm hover:text-primary transition-colors line-clamp-2"
				>
					{run.inputPreview || run.ui?.title || 'Untitled run'}
				</Link>
			),
		},
		{
			key: 'status',
			header: 'Status',
			render: (run) => <StatusBadge status={run.status} pulse={run.status === 'running'} />,
		},
		{
			key: 'createdAt',
			header: 'Started',
			render: (run) => (
				<span className="text-xs text-muted-foreground">
					{formatRelativeTime(String(run.createdAt))}
				</span>
			),
		},
		{
			key: 'duration',
			header: 'Duration',
			render: (run) => {
				if (!run.completedAt) return <span className="text-xs text-muted-foreground">-</span>;
				const durationMs = new Date(run.completedAt).getTime() - new Date(run.createdAt).getTime();
				const durationSecs = Math.floor(durationMs / 1000);
				return <span className="text-xs font-mono">{durationSecs}s</span>;
			},
		},
	];

	if (runs.length === 0) {
		return (
			<div className="rounded-lg border border-border bg-card p-12 text-center">
				<Play className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
				<h3 className="text-sm font-medium mb-1">No runs yet</h3>
				<p className="text-xs text-muted-foreground">
					Agent runs for this session will appear here
				</p>
			</div>
		);
	}

	return <DataTable columns={runColumns} data={runs} keyExtractor={(r) => r.runId} />;
}

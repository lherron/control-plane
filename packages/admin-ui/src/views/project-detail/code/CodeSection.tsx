import { Button } from '@/components/ui/button';
import { type Column, DataTable } from '@/components/ui/data-table';
import { cn } from '@/lib/utils';
import type { ProjectCode } from '@/types/api';
import { type LucideIcon, ToggleLeft, ToggleRight, Trash2, Wrench } from 'lucide-react';
import { formatShortDate, shortHash } from '../utils';

interface CodeSectionProps {
	title: string;
	icon: LucideIcon;
	entries: ProjectCode[];
	onEdit: (entry: ProjectCode) => void;
	onToggle: (entry: ProjectCode) => void;
	onDelete: (entry: ProjectCode) => void;
	onViewResources?: (entry: ProjectCode) => void;
}

export function CodeSection({
	title,
	icon: Icon,
	entries,
	onEdit,
	onToggle,
	onDelete,
	onViewResources,
}: CodeSectionProps) {
	if (!entries || entries.length === 0) {
		return (
			<div className="rounded-lg border border-border bg-card p-6 text-center text-sm text-muted-foreground">
				<Icon className="w-5 h-5 mx-auto mb-2" />
				No {title.toLowerCase()} configured
			</div>
		);
	}

	const columns: Column<ProjectCode>[] = [
		{
			key: 'name',
			header: 'Name',
			render: (entry) => (
				<div className="space-y-1">
					<div className="flex items-center gap-2">
						<span className="font-medium">{entry.name}</span>
						<OriginBadge entry={entry} />
					</div>
					<div className="text-xs text-muted-foreground">
						{entry.kind === 'hook' ? entry.events.join(', ') : entry.description}
					</div>
					<div className="text-[10px] text-muted-foreground font-mono">
						{entry.codeId} - {shortHash(entry.contentHash)}
					</div>
				</div>
			),
		},
		{
			key: 'priority',
			header: 'Priority',
			className: 'w-20',
			render: (entry) => <span className="font-mono text-xs">{entry.priority}</span>,
		},
		{
			key: 'updatedAt',
			header: 'Updated',
			className: 'w-28',
			render: (entry) => (
				<span className="text-xs text-muted-foreground">{formatShortDate(entry.updatedAt)}</span>
			),
		},
		{
			key: 'actions',
			header: '',
			className: 'w-40',
			render: (entry) => (
				<div className="flex items-center justify-end gap-2">
					{entry.kind === 'skill' &&
						entry.resources &&
						entry.resources.length > 0 &&
						onViewResources && (
							<Button
								variant="outline"
								size="sm"
								onClick={(e) => {
									e.stopPropagation();
									onViewResources(entry);
								}}
							>
								Resources
							</Button>
						)}
					<Button
						variant="ghost"
						size="icon-sm"
						onClick={(e) => {
							e.stopPropagation();
							onToggle(entry);
						}}
					>
						{entry.enabled ? (
							<ToggleRight className="w-4 h-4 text-status-healthy" />
						) : (
							<ToggleLeft className="w-4 h-4 text-muted-foreground" />
						)}
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						onClick={(e) => {
							e.stopPropagation();
							onEdit(entry);
						}}
					>
						<Wrench className="w-4 h-4" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						className="text-status-error"
						onClick={(e) => {
							e.stopPropagation();
							onDelete(entry);
						}}
					>
						<Trash2 className="w-4 h-4" />
					</Button>
				</div>
			),
		},
	];

	return (
		<div className="rounded-lg border border-border bg-card">
			<div className="px-4 py-3 border-b border-border flex items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
				<Icon className="w-4 h-4 text-primary" />
				{title}
				<span className="ml-auto text-[10px] text-muted-foreground">{entries.length}</span>
			</div>
			<DataTable columns={columns} data={entries} keyExtractor={(entry) => entry.codeId} />
		</div>
	);
}

function OriginBadge({ entry }: { entry: ProjectCode }) {
	const catalogId =
		entry.kind === 'skill' ? entry.skillId : entry.kind === 'hook' ? entry.hookId : entry.toolId;
	const label = catalogId ? 'catalog' : 'inline';
	return (
		<span
			className={cn(
				'px-2 py-0.5 rounded text-[10px] uppercase tracking-wider',
				catalogId ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
			)}
			title={catalogId || 'inline'}
		>
			{label}
		</span>
	);
}

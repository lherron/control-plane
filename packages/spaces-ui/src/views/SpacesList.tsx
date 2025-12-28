import { useMemo, useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, RefreshCw, Folder, UploadCloud, AlertTriangle } from 'lucide-react';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { createSpace, listSpaces, unpackArchive } from '@/lib/api-client';
import type { SpaceSummary } from '@lherron/spaces-shared';
import { cn } from '@/lib/utils';
import { CopyButton } from '@/components/CopyButton';
import { LayerBadge } from '@/components/LayerBadge';

export function SpacesList() {
	const navigate = useNavigate();
	const [searchParams, setSearchParams] = useSearchParams();
	const [query, setQuery] = useState('');
	const [createOpen, setCreateOpen] = useState(false);
	const [importOpen, setImportOpen] = useState(false);

	const { data, error, isLoading, refetch, isRefetching } = useApiData(listSpaces, { immediate: true });

	useEffect(() => {
		if (searchParams.get('create') === '1') {
			setCreateOpen(true);
			searchParams.delete('create');
			setSearchParams(searchParams, { replace: true });
		}
	}, [searchParams, setSearchParams]);

	const filtered = useMemo(() => {
		if (!data) return [];
		const q = query.trim().toLowerCase();
		if (!q) return data;
		return data.filter((space) =>
			[space.name, space.path, space.description].filter(Boolean).some((value) =>
				String(value).toLowerCase().includes(q)
			)
		);
	}, [data, query]);
	const hasSpaces = (data?.length ?? 0) > 0;
	const showEmpty = !isLoading && filtered.length === 0;

	const columns: Column<SpaceSummary>[] = [
		{
			key: 'name',
			header: 'Space',
			render: (space) => (
				<div className="space-y-1">
					<div className="flex items-center gap-2">
						<LayerBadge name={space.name} />
						<span className="font-medium">{space.name}</span>
					</div>
					{space.description && <div className="text-xs text-muted-foreground">{space.description}</div>}
					<div className="text-[10px] text-muted-foreground font-mono">{space.path}</div>
				</div>
			),
		},
		{
			key: 'counts',
			header: 'Refs / Local',
			className: 'w-40',
			render: (space) => (
				<div className="text-xs text-muted-foreground">
					<div className="font-mono">Refs {space.refsCount.total}</div>
					<div className="font-mono">Local {space.localCount.total}</div>
				</div>
			),
		},
		{
			key: 'updated',
			header: 'Last Build',
			className: 'w-32',
			render: (space) => (
				<span className="text-xs text-muted-foreground">
					{space.lastBuiltAt ? new Date(space.lastBuiltAt).toLocaleString() : '—'}
				</span>
			),
		},
		{
			key: 'warnings',
			header: 'Warnings',
			className: 'w-28',
			render: (space) => (
				space.warnings.length > 0 ? (
					<span className="inline-flex items-center gap-1 text-xs text-status-warning">
						<AlertTriangle className="w-3 h-3" />
						{space.warnings.length}
					</span>
				) : (
					<span className="text-xs text-muted-foreground">—</span>
				)
			),
		},
		{
			key: 'actions',
			header: '',
			className: 'w-20',
			render: (space) => (
				<div className="flex items-center justify-end gap-2">
					<CopyButton text={`asp run ${space.name}`} label="Command" />
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Open ${space.name}`}
						onClick={(event) => {
							event.stopPropagation();
							navigate(`/spaces/${space.name}`);
						}}
					>
						<Folder className="w-4 h-4" />
					</Button>
				</div>
			),
		},
	];

	return (
		<div className="space-y-6">
			<div className="flex items-center justify-between gap-4">
				<div>
					<h2 className="font-display text-2xl font-semibold">Spaces</h2>
					<p className="text-sm text-muted-foreground">Local spaces stored under your ASP_SPACES_DIR.</p>
				</div>
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
						Refresh
					</Button>
					<Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
						<UploadCloud className="w-4 h-4 mr-2" />
						Import Archive
					</Button>
					<Button size="sm" onClick={() => setCreateOpen(true)}>
						<Plus className="w-4 h-4 mr-2" />
						New Space
					</Button>
				</div>
			</div>

			<div className="flex items-center gap-3">
				<input
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					placeholder="Search spaces by name, path, description"
					className="w-full max-w-sm px-3 py-2 rounded-md border border-border bg-card text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
				/>
				<span className="text-xs text-muted-foreground">{filtered.length} spaces</span>
			</div>

			{error && <InlineError title="Failed to load spaces" message={error.message} onRetry={refetch} />}
			{!error && showEmpty && (
				<EmptyState
					hasSpaces={hasSpaces}
					onCreate={() => setCreateOpen(true)}
					onImport={() => setImportOpen(true)}
					onClearSearch={() => setQuery('')}
				/>
			)}

			{!error && !showEmpty && (
				<DataTable
					columns={columns}
					data={filtered}
					keyExtractor={(space) => space.name}
					onRowClick={(space) => navigate(`/spaces/${space.name}`)}
					emptyMessage={isLoading ? 'Loading spaces...' : 'No spaces yet. Create one to get started.'}
				/>
			)}

			{createOpen && <CreateSpaceModal onClose={() => setCreateOpen(false)} onCreated={() => refetch()} />}
			{importOpen && <ImportArchiveModal onClose={() => setImportOpen(false)} onImported={() => refetch()} />}
		</div>
	);
}

function EmptyState({
	hasSpaces,
	onCreate,
	onImport,
	onClearSearch,
}: {
	hasSpaces: boolean;
	onCreate: () => void;
	onImport: () => void;
	onClearSearch: () => void;
}) {
	return (
		<div className="rounded-2xl border border-dashed border-border bg-card/60 p-8 text-center space-y-4">
			<div className="mx-auto w-14 h-14 rounded-2xl bg-primary/10 border border-primary/30 flex items-center justify-center">
				<Folder className="w-6 h-6 text-primary" />
			</div>
			<div>
				<h3 className="font-display text-lg font-medium">
					{hasSpaces ? 'No spaces match that search' : 'Create your first space'}
				</h3>
				<p className="text-sm text-muted-foreground">
					{hasSpaces
						? 'Try a different keyword or clear the filter.'
						: 'Spaces collect refs and local code so you can compose reusable behaviors.'}
				</p>
			</div>
			<div className="flex flex-wrap justify-center gap-3">
				<Button variant="outline" onClick={onImport}>
					<UploadCloud className="w-4 h-4 mr-2" />
					Import archive
				</Button>
				<Button onClick={hasSpaces ? onClearSearch : onCreate}>
					{hasSpaces ? 'Clear search' : 'New space'}
				</Button>
			</div>
		</div>
	);
}

function CreateSpaceModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const { mutate: doCreate, isPending } = useApiMutation(createSpace);

	const handleCreate = async () => {
		await doCreate({ name, description: description || undefined });
		onCreated();
		onClose();
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/70" onClick={onClose} />
			<div className="relative w-full max-w-lg rounded-xl border border-border bg-card">
				<div className="px-5 py-4 border-b border-border">
					<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Create Space</div>
					<div className="font-display text-lg font-medium">New space</div>
				</div>
				<div className="p-5 space-y-4">
					<div>
						<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Name</label>
						<input value={name} onChange={(event) => setName(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
					</div>
					<div>
						<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Description</label>
						<textarea value={description} onChange={(event) => setDescription(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" rows={3} />
					</div>
				</div>
				<div className="px-5 py-4 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button onClick={handleCreate} disabled={!name.trim() || isPending}>Create</Button>
				</div>
			</div>
		</div>
	);
}

function ImportArchiveModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
	const [archivePath, setArchivePath] = useState('');
	const [spaceName, setSpaceName] = useState('');
	const [overwrite, setOverwrite] = useState(false);
	const { mutate: doUnpack, isPending } = useApiMutation(unpackArchive);

	const handleImport = async () => {
		await doUnpack({ archivePath, space: spaceName, overwrite });
		onImported();
		onClose();
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/70" onClick={onClose} />
			<div className="relative w-full max-w-lg rounded-xl border border-border bg-card">
				<div className="px-5 py-4 border-b border-border">
					<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Import Archive</div>
					<div className="font-display text-lg font-medium">Unpack .aspk</div>
				</div>
				<div className="p-5 space-y-4">
					<div>
						<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Archive path</label>
						<input value={archivePath} onChange={(event) => setArchivePath(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono" placeholder="/tmp/my-space.aspk" />
					</div>
					<div>
						<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Space name</label>
						<input value={spaceName} onChange={(event) => setSpaceName(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
					</div>
					<label className="flex items-center gap-2 text-xs text-muted-foreground">
						<input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
						Overwrite if space exists
					</label>
				</div>
				<div className="px-5 py-4 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button onClick={handleImport} disabled={!archivePath || !spaceName || isPending}>Import</Button>
				</div>
			</div>
		</div>
	);
}

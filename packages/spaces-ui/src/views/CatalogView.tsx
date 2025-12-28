import { useMemo, useState, useEffect } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BookOpen, Plug, Wrench, FileText, Plus, RefreshCw, Trash2, Pencil, X } from 'lucide-react';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import {
	createCatalogItem,
	deleteCatalogItem,
	getCatalogItem,
	listCatalog,
	updateCatalogItem,
	deleteSkillResource,
	listSkillResources,
	uploadSkillResource,
} from '@/lib/api-client';
import type { CatalogItemDetail, CatalogItemSummary, CatalogItemType, SkillResource } from '@lherron/spaces-shared';
import { cn } from '@/lib/utils';
import { CodeEditor } from '@/components/CodeEditor';

const tabs: Array<{ key: CatalogItemType; label: string; icon: typeof BookOpen }> = [
	{ key: 'skill', label: 'Skills', icon: BookOpen },
	{ key: 'hook', label: 'Hooks', icon: Plug },
	{ key: 'tool', label: 'Tools', icon: Wrench },
	{ key: 'command', label: 'Commands', icon: FileText },
];

export function CatalogView() {
	const { type } = useParams();
	const [searchParams, setSearchParams] = useSearchParams();
	const navigate = useNavigate();
	const [activeTab, setActiveTab] = useState<CatalogItemType>('skill');
	const [editorState, setEditorState] = useState<null | { mode: 'create' | 'edit'; id?: string }>(null);

	useEffect(() => {
		if (type && ['skill', 'hook', 'tool', 'command'].includes(type)) {
			setActiveTab(type as CatalogItemType);
		}
	}, [type]);

	useEffect(() => {
		if (searchParams.get('create') === '1') {
			setEditorState({ mode: 'create' });
			searchParams.delete('create');
			setSearchParams(searchParams, { replace: true });
		}
	}, [searchParams, setSearchParams]);

	const { data, error, refetch, isRefetching } = useApiData(() => listCatalog(activeTab), { immediate: true });

	const columns: Column<CatalogItemSummary>[] = useMemo(() => [
		{
			key: 'name',
			header: 'Item',
			render: (entry) => (
				<div>
					<div className="font-medium">{entry.name ?? entry.id}</div>
					<div className="text-xs text-muted-foreground">{entry.description}</div>
					<div className="text-[10px] text-muted-foreground font-mono">{entry.id}</div>
				</div>
			),
		},
		{
			key: 'usage',
			header: 'Usage',
			className: 'w-24',
			render: (entry) => <span className="text-xs font-mono">{entry.usageCount ?? 0}</span>,
		},
		{
			key: 'updatedAt',
			header: 'Updated',
			className: 'w-32',
			render: (entry) => (
				<span className="text-xs text-muted-foreground">
					{entry.updatedAt ? new Date(entry.updatedAt).toLocaleDateString() : '—'}
				</span>
			),
		},
		{
			key: 'actions',
			header: '',
			className: 'w-24',
			render: (entry) => (
				<div className="flex items-center justify-end gap-2">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Edit ${entry.name ?? entry.id}`}
						onClick={() => setEditorState({ mode: 'edit', id: entry.id })}
					>
						<Pencil className="w-4 h-4" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						className="text-status-error"
						aria-label={`Delete ${entry.name ?? entry.id}`}
						onClick={async () => {
							await deleteCatalogItem(activeTab, entry.id);
							refetch();
						}}
					>
						<Trash2 className="w-4 h-4" />
					</Button>
				</div>
			),
		},
	], [activeTab, refetch]);

	return (
		<div className="space-y-6">
			<div className="flex items-center justify-between gap-4">
				<div>
					<h2 className="font-display text-2xl font-semibold">Catalog</h2>
					<p className="text-sm text-muted-foreground">Global library shared across spaces.</p>
				</div>
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
						Refresh
					</Button>
					<Button size="sm" onClick={() => setEditorState({ mode: 'create' })}>
						<Plus className="w-4 h-4 mr-2" />
						New Item
					</Button>
				</div>
			</div>

			<div className="flex gap-2">
				{tabs.map((tab) => (
					<button
						key={tab.key}
						onClick={() => {
							setActiveTab(tab.key);
							navigate(`/catalog/${tab.key}`);
						}}
						className={cn(
							'px-3 py-1.5 rounded-md border text-xs uppercase tracking-wider flex items-center gap-2',
							activeTab === tab.key
								? 'border-primary bg-primary/10 text-primary'
								: 'border-border text-muted-foreground hover:bg-muted/40'
						)}
					>
						<tab.icon className="w-4 h-4" />
						{tab.label}
					</button>
				))}
			</div>

			{error && <InlineError title="Failed to load catalog" message={error.message} onRetry={refetch} />}
			{!error && (
				<DataTable
					columns={columns}
					data={data ?? []}
					keyExtractor={(entry) => entry.id}
					emptyMessage="No catalog items yet."
				/>
			)}

			{editorState && (
				<CatalogEditor
					mode={editorState.mode}
					activeType={activeTab}
					itemId={editorState.id}
					onClose={() => setEditorState(null)}
					onSaved={() => {
						setEditorState(null);
						refetch();
					}}
				/>
			)}
		</div>
	);
}

function CatalogEditor({
	mode,
	activeType,
	itemId,
	onClose,
	onSaved,
}: {
	mode: 'create' | 'edit';
	activeType: CatalogItemType;
	itemId?: string;
	onClose: () => void;
	onSaved: () => void;
}) {
	const [id, setId] = useState(itemId ?? '');
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [content, setContent] = useState('');
	const [events, setEvents] = useState('');
	const [schema, setSchema] = useState('{\n  "type": "object"\n}');
	const [resources, setResources] = useState<SkillResource[]>([]);
	const [resourcePath, setResourcePath] = useState('');
	const [resourceText, setResourceText] = useState('');
	const [resourceFile, setResourceFile] = useState<File | null>(null);
	const [resourceBusy, setResourceBusy] = useState(false);
	const { mutate: doCreate, isPending: creating } = useApiMutation(createCatalogItem);
	const { mutate: doUpdate, isPending: updating } = useApiMutation(updateCatalogItem);

	useEffect(() => {
		if (mode === 'edit' && itemId) {
			void (async () => {
				const detail = await getCatalogItem(activeType, itemId);
				setName(detail.name ?? itemId);
				setDescription(detail.description ?? '');
				if (detail.typescript) setContent(detail.typescript);
				if (detail.markdown) setContent(detail.markdown);
				if (detail.events) setEvents(detail.events.join(', '));
				if (detail.schema) setSchema(JSON.stringify(detail.schema, null, 2));
			})();
		}
	}, [mode, itemId, activeType]);

	useEffect(() => {
		if (activeType !== 'skill' || mode !== 'edit' || !itemId) {
			setResources([]);
			return;
		}
		void (async () => {
			const list = await listSkillResources(itemId);
			setResources(Array.isArray(list) ? list : []);
		})();
	}, [activeType, mode, itemId]);

	const language = activeType === 'skill' || activeType === 'command' ? 'markdown' : 'typescript';

	const handleSave = async () => {
		const payload: Partial<CatalogItemDetail> & { id?: string } = {
			id,
			name,
			description,
		};
		if (activeType === 'skill' || activeType === 'command') {
			payload.markdown = content;
		}
		if (activeType === 'hook' || activeType === 'tool') {
			payload.typescript = content;
		}
		if (activeType === 'hook') {
			payload.events = events.split(',').map((value) => value.trim()).filter(Boolean);
		}
		if (activeType === 'tool') {
			try {
				payload.schema = JSON.parse(schema || '{}');
			} catch {
				payload.schema = {};
			}
		}

		if (mode === 'create') {
			if (!id) return;
			await doCreate(activeType, { ...payload, id });
		} else if (itemId) {
			await doUpdate(activeType, itemId, payload);
		}
		onSaved();
	};

	const handleUploadResource = async () => {
		if (!itemId) return;
		const path = resourcePath || resourceFile?.name;
		if (!path) return;
		setResourceBusy(true);
		try {
			let contentBase64 = '';
			if (resourceFile) {
				contentBase64 = await fileToBase64(resourceFile);
			} else {
				contentBase64 = btoa(unescape(encodeURIComponent(resourceText)));
			}
			await uploadSkillResource(itemId, { path, contentBase64 });
			setResourcePath('');
			setResourceText('');
			setResourceFile(null);
			const list = await listSkillResources(itemId);
			setResources(Array.isArray(list) ? list : []);
		} finally {
			setResourceBusy(false);
		}
	};

	const handleDeleteResource = async (path: string) => {
		if (!itemId) return;
		await deleteSkillResource(itemId, { path });
		const list = await listSkillResources(itemId);
		setResources(Array.isArray(list) ? list : []);
	};

	const formatBytes = (bytes: number) => {
		if (bytes < 1024) return `${bytes} B`;
		const kb = bytes / 1024;
		if (kb < 1024) return `${kb.toFixed(1)} KB`;
		return `${(kb / 1024).toFixed(1)} MB`;
	};

	const fileToBase64 = (file: File) =>
		new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onerror = () => reject(new Error('Failed to read file'));
			reader.onload = () => {
				const result = String(reader.result ?? '');
				const base64 = result.includes(',') ? result.split(',')[1] ?? '' : result;
				resolve(base64);
			};
			reader.readAsDataURL(file);
		});

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/70" onClick={onClose} />
			<div className="relative w-full max-w-4xl rounded-xl border border-border bg-card">
				<div className="px-5 py-4 border-b border-border flex items-center justify-between">
					<div>
						<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">{mode === 'create' ? 'Create' : 'Edit'} {activeType}</div>
						<div className="font-display text-lg font-medium">Catalog item</div>
					</div>
					<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close editor">
						<X className="w-4 h-4" />
					</Button>
				</div>
				<div className="p-5 space-y-4">
					{mode === 'create' && (
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">ID</label>
							<input value={id} onChange={(event) => setId(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono" />
						</div>
					)}
					<div className="grid md:grid-cols-2 gap-4">
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Name</label>
							<input value={name} onChange={(event) => setName(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
						</div>
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Description</label>
							<input value={description} onChange={(event) => setDescription(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
						</div>
					</div>
					{activeType === 'hook' && (
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Events</label>
							<input value={events} onChange={(event) => setEvents(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono" />
						</div>
					)}
					{activeType === 'tool' && (
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Schema</label>
							<CodeEditor value={schema} onChange={setSchema} language="json" height="160px" />
						</div>
					)}
					<CodeEditor value={content} onChange={setContent} language={language} height="320px" />

					{activeType === 'skill' && (
						<div className="rounded-lg border border-border bg-muted/20 p-4 space-y-3">
							<div className="flex items-center justify-between">
								<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Resources</div>
								{mode === 'edit' && itemId && (
									<Button
										size="xs"
										variant="outline"
										onClick={async () => {
											const list = await listSkillResources(itemId);
											setResources(Array.isArray(list) ? list : []);
										}}
									>
										Refresh
									</Button>
								)}
							</div>

							{mode !== 'edit' || !itemId ? (
								<div className="text-xs text-muted-foreground">
									Save the skill first to add resource files.
								</div>
							) : (
								<>
									<div className="space-y-2">
										{resources.length === 0 && (
											<div className="text-xs text-muted-foreground">No resources yet.</div>
										)}
										{resources.map((resource) => (
											<div key={resource.path} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/60 px-3 py-2">
												<div>
													<div className="text-xs font-mono">{resource.path}</div>
													<div className="text-[10px] text-muted-foreground">
														{formatBytes(resource.sizeBytes)} • {new Date(resource.lastUpdatedAt).toLocaleString()}
													</div>
												</div>
												<Button
													variant="ghost"
													size="icon-sm"
													className="text-status-error"
													aria-label={`Delete resource ${resource.path}`}
													onClick={() => handleDeleteResource(resource.path)}
												>
													<Trash2 className="w-4 h-4" />
												</Button>
											</div>
										))}
									</div>

									<div className="border-t border-border pt-3 space-y-3">
										<div className="grid gap-3 md:grid-cols-2">
											<div>
												<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Path</label>
												<input
													value={resourcePath}
													onChange={(event) => setResourcePath(event.target.value)}
													placeholder="resources/snippet.md"
													className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
												/>
											</div>
											<div>
												<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">File</label>
												<input
													type="file"
													onChange={(event) => {
														const file = event.target.files?.[0] ?? null;
														setResourceFile(file);
														if (file && !resourcePath) {
															setResourcePath(file.name);
														}
													}}
													className="w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-muted/50 file:px-3 file:py-1.5 file:text-xs file:font-medium"
												/>
											</div>
										</div>
										<div>
											<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Inline content</label>
											<textarea
												value={resourceText}
												onChange={(event) => setResourceText(event.target.value)}
												placeholder="Optional text payload (ignored if a file is selected)."
												className="w-full min-h-[80px] px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
											/>
										</div>
										<Button
											size="sm"
											variant="outline"
											onClick={handleUploadResource}
											disabled={resourceBusy || (!resourceFile && !resourceText) || !resourcePath}
										>
											Upload resource
										</Button>
									</div>
								</>
							)}
						</div>
					)}
				</div>
				<div className="px-5 py-4 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button onClick={handleSave} disabled={creating || updating}>{mode === 'create' ? 'Create' : 'Save'}</Button>
				</div>
			</div>
		</div>
	);
}

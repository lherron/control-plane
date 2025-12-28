import { useMemo, useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { Plus, RefreshCw, Wrench, FileText, BookOpen, Code2, Trash2, Hammer, X } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import {
	addSpaceRefs,
	createLocalItem,
	deleteLocalItem,
	getSpace,
	getSpaceIntegrity,
	injectCatalogItem,
	materializeSpace,
	promoteLocalItem,
	removeSpaceRef,
	updateLocalItem,
	updateSpace,
	writeSpaceFile,
	readSpaceFile,
} from '@/lib/api-client';
import type { CatalogItemType, SpaceDetail as SpaceDetailType } from '@lherron/spaces-shared';
import { cn } from '@/lib/utils';
import { CopyButton } from '@/components/CopyButton';
import { LayerBadge } from '@/components/LayerBadge';
import { CodeEditor } from '@/components/CodeEditor';
import { useDiagnostics } from '@/contexts/DiagnosticsContext';

const LOCAL_TYPES: { label: string; type: CatalogItemType; icon: typeof BookOpen }[] = [
	{ label: 'Skills', type: 'skill', icon: BookOpen },
	{ label: 'Hooks', type: 'hook', icon: Wrench },
	{ label: 'Tools', type: 'tool', icon: Code2 },
	{ label: 'Commands', type: 'command', icon: FileText },
];

export function SpaceDetail() {
	const { spaceName } = useParams();
	const [activeTab, setActiveTab] = useState('overview');
	const [editor, setEditor] = useState<null | { type: CatalogItemType; name: string; path: string }>(null);
	const [outputDir, setOutputDir] = useState('');
	const [format, setFormat] = useState<'plugin' | 'standalone'>('plugin');
	const [clean, setClean] = useState(true);
	const [lastManifest, setLastManifest] = useState<null | unknown>(null);

	const { setEntry } = useDiagnostics();

	const {
		data: space,
		error,
		refetch,
		isRefetching,
	} = useApiData<SpaceDetailType>(() => getSpace(spaceName ?? ''), { immediate: Boolean(spaceName) });

	const { data: integrity, refetch: refetchIntegrity } = useApiData(
		() => getSpaceIntegrity(spaceName ?? ''),
		{ immediate: false }
	);

	const { mutate: doUpdateDescription, isPending: isUpdating } = useApiMutation(updateSpace);
	const { mutate: doAddRefs } = useApiMutation(addSpaceRefs);
	const { mutate: doRemoveRef } = useApiMutation(removeSpaceRef);
	const { mutate: doCreateLocal } = useApiMutation(createLocalItem);
	const { mutate: doDeleteLocal } = useApiMutation(deleteLocalItem);
	const { mutate: doUpdateLocal } = useApiMutation(updateLocalItem);
	const { mutate: doInject } = useApiMutation(injectCatalogItem);
	const { mutate: doPromote } = useApiMutation(promoteLocalItem);
	const { mutate: doMaterialize, isPending: isMaterializing } = useApiMutation(materializeSpace);

	const [descriptionDraft, setDescriptionDraft] = useState('');

	useEffect(() => {
		setDescriptionDraft(space?.description ?? '');
	}, [space?.description]);

	const groupedLocal = useMemo(() => {
		const grouped: Record<CatalogItemType, typeof space.local.skills> = {
			skill: space?.local.skills ?? [],
			hook: space?.local.hooks ?? [],
			tool: space?.local.tools ?? [],
			command: space?.local.commands ?? [],
		};
		return grouped;
	}, [space]);

	if (!spaceName) {
		return <div className="text-sm text-muted-foreground">Missing space name.</div>;
	}

	return (
		<div className="space-y-6">
			<div className="flex items-center justify-between gap-4">
				<div>
					<div className="flex items-center gap-2">
						<LayerBadge name={spaceName} />
						<h2 className="font-display text-2xl font-semibold">{spaceName}</h2>
					</div>
					<p className="text-sm text-muted-foreground">{space?.path}</p>
				</div>
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
						Refresh
					</Button>
					<CopyButton text={`asp run ${spaceName}`} label="Command" />
				</div>
			</div>

			{error && <InlineError title="Failed to load space" message={error.message} onRetry={refetch} />}

			{space && (
				<Tabs value={activeTab} onValueChange={setActiveTab}>
					<TabsList>
						<TabsTrigger value="overview">Overview</TabsTrigger>
						<TabsTrigger value="refs">Refs</TabsTrigger>
						<TabsTrigger value="local">Local</TabsTrigger>
						<TabsTrigger value="build">Build</TabsTrigger>
						<TabsTrigger value="integrity">Integrity</TabsTrigger>
					</TabsList>

					<TabsContent value="overview" className="space-y-6">
						<div className="pane-surface">
							<div className="pane-header">Description</div>
							<div className="p-4 space-y-3">
								<textarea
									value={descriptionDraft}
									onChange={(event) => setDescriptionDraft(event.target.value)}
									className="w-full min-h-[120px] rounded-md border border-border bg-muted/30 px-3 py-2 text-sm"
								/>
								<div className="flex justify-end">
									<Button
										size="sm"
										disabled={isUpdating}
										onClick={async () => {
											await doUpdateDescription(spaceName, { description: descriptionDraft });
											refetch();
										}}
									>
										Save Description
									</Button>
								</div>
							</div>
						</div>
					</TabsContent>

					<TabsContent value="refs" className="space-y-6">
						<RefsPanel
							space={space}
							spaceName={spaceName}
							onAdd={async (refs) => {
								await doAddRefs(spaceName, refs);
								refetch();
							}}
							onRemove={async (ref) => {
								await doRemoveRef(spaceName, ref);
								refetch();
							}}
							onInject={async (ref, name) => {
								await doInject(spaceName, { catalogRef: ref, asLocalName: name });
								refetch();
							}}
						/>
					</TabsContent>

					<TabsContent value="local" className="space-y-6">
						<div className="grid gap-4">
							{LOCAL_TYPES.map((group) => (
								<div key={group.type} className="pane-surface">
									<div className="pane-header">
										<span>{group.label}</span>
										<Button
											size="xs"
											variant="outline"
											onClick={async () => {
												const name = window.prompt(`New ${group.type} name`);
												if (!name) return;
												await doCreateLocal(spaceName, group.type, { name });
												refetch();
											}}
										>
											<Plus className="w-3 h-3 mr-1" />
											New
										</Button>
									</div>
									<div className="p-4 space-y-3">
										{groupedLocal[group.type].length === 0 && (
											<div className="text-xs text-muted-foreground">No local {group.label.toLowerCase()}.</div>
										)}
										{groupedLocal[group.type].map((item) => (
											<div key={item.name} className="flex items-start justify-between gap-3 border border-border rounded-lg p-3">
												<div>
													<div className="font-medium text-sm">{item.name}</div>
													<div className="text-xs text-muted-foreground font-mono">{item.path}</div>
												</div>
												<div className="flex items-center gap-2">
													<Button
														size="xs"
														variant="outline"
														onClick={() => setEditor({ type: group.type, name: item.name, path: item.path })}
													>
														Edit
													</Button>
													<Button
														size="xs"
														variant="outline"
														onClick={async () => {
															await doPromote(spaceName, { type: group.type, name: item.name });
														}}
													>
														Publish
													</Button>
													<Button
														variant="ghost"
														size="icon-sm"
														className="text-status-error"
														aria-label={`Delete ${item.name}`}
														onClick={async () => {
															await doDeleteLocal(spaceName, group.type, item.name, false);
															refetch();
														}}
													>
														<Trash2 className="w-4 h-4" />
													</Button>
												</div>
											</div>
										))}
									</div>
								</div>
							))}
						</div>
					</TabsContent>

					<TabsContent value="build" className="space-y-6">
						<div className="pane-surface">
							<div className="pane-header">Materialize</div>
							<div className="p-4 space-y-4">
								<div>
									<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Output dir</label>
									<input
										value={outputDir}
										onChange={(event) => setOutputDir(event.target.value)}
										placeholder="Defaults to ./dist"
										className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
									/>
								</div>
								<div className="flex items-center gap-3">
									<select value={format} onChange={(event) => setFormat(event.target.value as 'plugin' | 'standalone')} className="px-3 py-2 rounded-md border border-border bg-muted/30 text-sm">
										<option value="plugin">plugin</option>
										<option value="standalone">standalone</option>
									</select>
									<label className="flex items-center gap-2 text-xs text-muted-foreground">
										<input type="checkbox" checked={clean} onChange={(event) => setClean(event.target.checked)} />
										Clean output
									</label>
								</div>
								<Button
									onClick={async () => {
										const startedAt = Date.now();
										const entryId = `materialize-${startedAt}`;
										setEntry({
											id: entryId,
											title: `Materialize ${spaceName}`,
											status: 'running',
											startedAt,
											logs: [],
											payload: { outputDir, format, clean },
										});
										try {
											const manifest = await doMaterialize(spaceName, {
												outputDir: outputDir || undefined,
												format,
												clean,
											});
											if (manifest?.outputDir) {
												setOutputDir(manifest.outputDir);
											}
											setLastManifest(manifest);
											setEntry({
												id: entryId,
												title: `Materialize ${spaceName}`,
												status: 'success',
												startedAt,
												completedAt: Date.now(),
												logs: [],
												payload: { outputDir: manifest?.outputDir ?? outputDir, format, clean },
											});
										} catch (err) {
											setEntry({
												id: entryId,
												title: `Materialize ${spaceName}`,
												status: 'error',
												startedAt,
												completedAt: Date.now(),
												logs: [],
												payload: { outputDir, format, clean },
												error: err instanceof Error ? err.message : 'Materialize failed',
											});
										}
									}}
									disabled={isMaterializing}
								>
									<Hammer className="w-4 h-4 mr-2" />
									Materialize
								</Button>
								{outputDir && (
									<div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
										<CopyButton text={outputDir} label="Copy output path" />
										<CopyButton text={`claude --plugin-dir ${outputDir}`} label="Copy run command" />
									</div>
								)}
							</div>
						</div>
						{lastManifest && (
							<pre className="text-xs bg-muted/30 border border-border rounded-lg p-4 overflow-x-auto">
								{JSON.stringify(lastManifest, null, 2)}
							</pre>
						)}
					</TabsContent>

					<TabsContent value="integrity" className="space-y-6">
						<div className="pane-surface">
							<div className="pane-header">
								Integrity Report
								<Button size="xs" variant="outline" onClick={() => refetchIntegrity()}>
									Refresh
								</Button>
							</div>
							<div className="p-4">
								{!integrity && <div className="text-xs text-muted-foreground">Run an integrity check to see issues.</div>}
								{integrity && (
									<div className="space-y-2">
										{integrity.issues.length === 0 ? (
											<div className="text-xs text-muted-foreground">No issues detected.</div>
										) : (
											integrity.issues.map((issue, index) => (
												<div key={`${issue.kind}-${index}`} className="text-xs text-status-warning">
													[{issue.kind}] {issue.message}
												</div>
											))
										)}
									</div>
								)}
							</div>
						</div>
					</TabsContent>
				</Tabs>
			)}

			{editor && space && (
				<LocalEditor
					spaceName={spaceName}
					space={space}
					entry={editor}
					onClose={() => setEditor(null)}
					onSaved={() => refetch()}
					onUpdateMeta={async (payload) => {
						await doUpdateLocal(spaceName, editor.type, editor.name, payload);
						refetch();
					}}
				/>
			)}
		</div>
	);
}

function RefsPanel({
	space,
	spaceName,
	onAdd,
	onRemove,
	onInject,
}: {
	space: SpaceDetailType;
	spaceName: string;
	onAdd: (refs: string[]) => Promise<void>;
	onRemove: (ref: string) => Promise<void>;
	onInject: (ref: string, name?: string) => Promise<void>;
}) {
	const [refInput, setRefInput] = useState('');

	return (
		<div className="pane-surface">
			<div className="pane-header">Catalog refs</div>
			<div className="p-4 space-y-4">
				<div className="flex items-center gap-2">
					<input
						value={refInput}
						onChange={(event) => setRefInput(event.target.value)}
						placeholder="skill:code-review hook:pre-tool-check"
						className="flex-1 px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
					/>
					<Button
						onClick={async () => {
							const refs = refInput.split(/[\s,]+/).filter(Boolean);
							if (refs.length === 0) return;
							await onAdd(refs);
							setRefInput('');
						}}
					>
						Add refs
					</Button>
				</div>
				<div className="space-y-2">
					{space.refs.length === 0 && <div className="text-xs text-muted-foreground">No refs yet.</div>}
					{space.refs.map((ref) => (
						<div key={ref.catalog} className="flex items-center justify-between gap-2 border border-border rounded-lg p-3">
							<div className="font-mono text-xs">{ref.catalog}</div>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									size="xs"
									onClick={() => onInject(ref.catalog)}
								>
									Inject
								</Button>
								<Button
									variant="ghost"
									size="icon-sm"
									className="text-status-error"
									aria-label={`Remove ${ref.catalog}`}
									onClick={() => onRemove(ref.catalog)}
								>
									<Trash2 className="w-4 h-4" />
								</Button>
							</div>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

function LocalEditor({
	spaceName,
	space,
	entry,
	onClose,
	onSaved,
	onUpdateMeta,
}: {
	spaceName: string;
	space: SpaceDetailType;
	entry: { type: CatalogItemType; name: string; path: string };
	onClose: () => void;
	onSaved: () => void;
	onUpdateMeta: (payload: { description?: string; events?: string[]; newName?: string; path?: string }) => Promise<void>;
}) {
	const [content, setContent] = useState('');
	const [etag, setEtag] = useState<string | undefined>(undefined);
	const [description, setDescription] = useState('');
	const [events, setEvents] = useState('');
	const [newName, setNewName] = useState(entry.name);
	const [path, setPath] = useState(entry.path);

	useEffect(() => {
		let active = true;
		const load = async () => {
			const file = await readSpaceFile(spaceName, entry.path);
			if (!active) return;
			setContent(file.content);
			setEtag(file.etag);
			setPath(entry.path);
			const metaEntry = findMeta(space, entry);
			if (metaEntry && 'description' in metaEntry) setDescription(metaEntry.description ?? '');
			if (metaEntry && 'events' in metaEntry) setEvents(metaEntry.events.join(', '));
		};
		void load();
		return () => {
			active = false;
		};
	}, [entry, space, spaceName]);

	const language = entry.type === 'skill' || entry.type === 'command' ? 'markdown' : 'typescript';

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/70" onClick={onClose} />
			<div className="relative w-full max-w-4xl rounded-xl border border-border bg-card">
				<div className="px-5 py-4 border-b border-border flex items-center justify-between">
					<div>
						<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Edit {entry.type}</div>
						<div className="font-display text-lg font-medium">{entry.name}</div>
					</div>
					<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close editor">
						<X className="w-4 h-4" />
					</Button>
				</div>
				<div className="p-5 space-y-4">
					<div className="grid md:grid-cols-2 gap-4">
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Name</label>
							<input value={newName} onChange={(event) => setNewName(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
						</div>
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Path</label>
							<input value={path} onChange={(event) => setPath(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono" />
						</div>
					</div>
					{entry.type !== 'hook' && entry.type !== 'tool' && (
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Description</label>
							<input value={description} onChange={(event) => setDescription(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm" />
						</div>
					)}
					{entry.type === 'hook' && (
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Events</label>
							<input value={events} onChange={(event) => setEvents(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono" placeholder="PreToolUse, PostToolUse" />
						</div>
					)}
					<CodeEditor value={content} onChange={setContent} language={language} height="360px" />
				</div>
				<div className="px-5 py-4 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>Cancel</Button>
					<Button
						onClick={async () => {
							await onUpdateMeta({
								newName: newName !== entry.name ? newName : undefined,
								path: path !== entry.path ? path : undefined,
								description: description || undefined,
								events: events ? events.split(',').map((v) => v.trim()).filter(Boolean) : undefined,
							});
							await writeSpaceFile(spaceName, { path, content, etag });
							onSaved();
							onClose();
						}}
					>
						Save
					</Button>
				</div>
			</div>
		</div>
	);
}

function findMeta(space: SpaceDetailType, entry: { type: CatalogItemType; name: string }) {
	switch (entry.type) {
		case 'skill':
			return space.local.skills.find((item) => item.name === entry.name);
		case 'hook':
			return space.local.hooks.find((item) => item.name === entry.name);
		case 'tool':
			return space.local.tools.find((item) => item.name === entry.name);
		case 'command':
			return space.local.commands.find((item) => item.name === entry.name);
		default:
			return undefined;
	}
}

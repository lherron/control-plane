import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Layers3, Play, RefreshCw, Wrench, BookOpen, Code2, FileText, AlertTriangle, Terminal as TerminalIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useApiData, useApiMutation } from '@/hooks';
import { listSpaces, materializeCompose, resolveCompose, startTerminalSession } from '@/lib/api-client';
import type { ResolvedMerge, ResolvedMergeItem, ResolvedItem, SpaceSummary } from '@lherron/spaces-shared';
import { LayerBadge, LayerPill } from '@/components/LayerBadge';
import { cn } from '@/lib/utils';
import { CopyButton } from '@/components/CopyButton';
import { TerminalPane } from '@/components/TerminalPane';
import { diffLines } from 'diff';

const GROUPS: Array<{ key: keyof ResolvedMerge; label: string; icon: typeof BookOpen }> = [
	{ key: 'skills', label: 'Skills', icon: BookOpen },
	{ key: 'hooks', label: 'Hooks', icon: Wrench },
	{ key: 'tools', label: 'Tools', icon: Code2 },
	{ key: 'commands', label: 'Commands', icon: FileText },
];

export function ComposeView() {
	const { data: spaces, refetch, isRefetching } = useApiData(listSpaces, { immediate: true });
	const [selected, setSelected] = useState<string[]>([]);
	const [resolved, setResolved] = useState<ResolvedMerge | null>(null);
	const [activeItem, setActiveItem] = useState<ResolvedMergeItem<ResolvedItem> | null>(null);
	const [outputDir, setOutputDir] = useState('');
	const [format, setFormat] = useState<'plugin' | 'standalone'>('plugin');
	const [clean, setClean] = useState(true);
	const [terminalSessionId, setTerminalSessionId] = useState<string | null>(null);
	const [showDiff, setShowDiff] = useState(false);

	const { mutate: doResolve, isPending: isResolving } = useApiMutation(resolveCompose);
	const { mutate: doMaterialize, isPending: isMaterializing } = useApiMutation(materializeCompose);
	const { mutate: doStartTerminal } = useApiMutation(startTerminalSession);

	const availableSpaces = useMemo(() => spaces ?? [], [spaces]);

	const addSpace = (name: string) => {
		if (!selected.includes(name)) {
			setSelected((prev) => [...prev, name]);
		}
	};

	const moveSpace = (from: number, to: number) => {
		setSelected((prev) => {
			const next = [...prev];
			const [item] = next.splice(from, 1);
			next.splice(to, 0, item);
			return next;
		});
	};

	const handleResolve = async () => {
		const result = await doResolve(selected);
		if (result) setResolved(result);
	};

	const handleMaterialize = async () => {
		const manifest = await doMaterialize({
			spaces: selected,
			outputDir: outputDir || undefined,
			format,
			clean,
		});
		if (manifest) {
			setOutputDir(manifest.outputDir);
		}
	};

	const handleStartTerminal = async () => {
		if (!outputDir) return;
		const session = await doStartTerminal({
			command: 'claude',
			args: ['--plugin-dir', outputDir],
			cwd: outputDir,
		});
		if (session?.id) setTerminalSessionId(session.id);
	};

	return (
		<div className="space-y-6">
			<div className="flex items-center justify-between gap-4">
				<div>
					<h2 className="font-display text-2xl font-semibold">Compose</h2>
					<p className="text-sm text-muted-foreground">Layer spaces, preview merges, and materialize outputs.</p>
				</div>
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
						<RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
						Refresh
					</Button>
					<Button size="sm" onClick={handleResolve} disabled={selected.length === 0 || isResolving}>
						Resolve
					</Button>
				</div>
			</div>

			<div className="grid grid-cols-1 xl:grid-cols-[280px_minmax(0,1fr)_360px] gap-4">
				<div className="pane-surface">
					<div className="pane-header">Layers</div>
					<div className="p-4 space-y-4">
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Add space</label>
							<select
								className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm"
								onChange={(event) => {
									addSpace(event.target.value);
									event.currentTarget.selectedIndex = 0;
								}}
							>
								<option value="">Select space...</option>
								{availableSpaces.map((space) => (
									<option key={space.name} value={space.name}>
										{space.name}
									</option>
								))}
							</select>
						</div>
						<div className="space-y-2">
							{selected.length === 0 && (
								<div className="text-xs text-muted-foreground">No spaces selected.</div>
							)}
							{selected.map((spaceName, index) => (
								<div
									key={spaceName}
									draggable
									onDragStart={(event) => {
										event.dataTransfer.setData('text/plain', String(index));
									}}
									onDragOver={(event) => event.preventDefault()}
									onDrop={(event) => {
										const from = Number(event.dataTransfer.getData('text/plain'));
										moveSpace(from, index);
									}}
									className="flex items-center justify-between gap-2 rounded-lg border border-border p-2 bg-muted/30"
								>
									<LayerPill name={spaceName} className="text-[10px]" />
									<div className="flex items-center gap-1">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Move ${spaceName} up`}
											onClick={() => moveSpace(index, Math.max(0, index - 1))}
										>
											<ArrowUp className="w-3 h-3" />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Move ${spaceName} down`}
											onClick={() => moveSpace(index, Math.min(selected.length - 1, index + 1))}
										>
											<ArrowDown className="w-3 h-3" />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Remove ${spaceName}`}
											onClick={() => setSelected((prev) => prev.filter((item) => item !== spaceName))}
										>
											<Layers3 className="w-3 h-3" />
										</Button>
									</div>
								</div>
							))}
						</div>
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header">
						Merged Output
						{resolved && resolved.conflicts.length > 0 && (
							<span className="inline-flex items-center gap-1 text-status-warning text-xs">
								<AlertTriangle className="w-3 h-3" />
								{resolved.conflicts.length} conflicts
							</span>
						)}
					</div>
					<div className="p-4 space-y-4">
						{!resolved && (
							<div className="text-xs text-muted-foreground">Resolve to preview the merged output.</div>
						)}
						{resolved && (
							<div className="space-y-4">
								{GROUPS.map((group) => {
									const items = resolved[group.key] as ResolvedMergeItem<ResolvedItem>[];
									return (
										<div key={group.key}>
											<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground mb-2 flex items-center gap-2">
												<group.icon className="w-3 h-3" />
												{group.label}
											</div>
											<div className="space-y-2">
												{items.length === 0 && (
													<div className="text-xs text-muted-foreground">No {group.label.toLowerCase()}.</div>
												)}
												{items.map((item) => (
													<button
														key={`${group.key}-${item.item.name}-${item.source}`}
														onClick={() => setActiveItem(item)}
														className={cn(
															'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left text-sm',
															activeItem?.item.name === item.item.name ? 'border-primary/50 bg-primary/10' : 'border-border bg-muted/20'
														)}
													>
														<div>
															<div className="font-medium">{item.item.name}</div>
															<div className="text-[10px] text-muted-foreground font-mono">{item.source}</div>
														</div>
														<ChevronRight className="w-3 h-3 text-muted-foreground" />
													</button>
												))}
											</div>
										</div>
									);
								})}
							</div>
						)}
					</div>
				</div>

				<div className="pane-surface flex flex-col">
					<div className="pane-header">Inspector</div>
					<div className="p-4 space-y-4 flex-1 overflow-y-auto">
						{!activeItem && <div className="text-xs text-muted-foreground">Select a merged item to inspect.</div>}
						{activeItem && (
							<div className="space-y-3">
								<div>
									<LayerBadge name={activeItem.source}>{activeItem.source}</LayerBadge>
									<div className="font-display text-lg font-medium mt-2">{activeItem.item.name}</div>
									<div className="text-xs text-muted-foreground">{activeItem.item.kind}</div>
								</div>
								{activeItem.item.kind === 'skill' && (
									<pre className="text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">{activeItem.item.markdown.slice(0, 800)}</pre>
								)}
								{activeItem.item.kind === 'hook' && (
									<pre className="text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">{activeItem.item.typescript.slice(0, 800)}</pre>
								)}
								{activeItem.item.kind === 'tool' && (
									<pre className="text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">{activeItem.item.typescript.slice(0, 800)}</pre>
								)}
								{activeItem.item.kind === 'command' && (
									<pre className="text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">{activeItem.item.markdown.slice(0, 800)}</pre>
								)}

								{showDiff && resolved && (
									<DiffView item={activeItem} resolved={resolved} />
								)}
								<Button variant="outline" size="sm" onClick={() => setShowDiff((prev) => !prev)}>
									{showDiff ? 'Hide diff' : 'Show diff (post‑MVP)'}
								</Button>
							</div>
						)}
					</div>
					<div className="border-t border-border p-4 space-y-3">
						<div>
							<label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Output dir</label>
							<input
								value={outputDir}
								onChange={(event) => setOutputDir(event.target.value)}
								className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs font-mono"
								placeholder="Defaults to ASP_TEMP_DIR"
							/>
						</div>
						<div className="flex items-center gap-2">
							<select value={format} onChange={(event) => setFormat(event.target.value as 'plugin' | 'standalone')} className="px-2 py-1 rounded-md border border-border bg-muted/30 text-xs">
								<option value="plugin">plugin</option>
								<option value="standalone">standalone</option>
							</select>
							<label className="flex items-center gap-2 text-xs text-muted-foreground">
								<input type="checkbox" checked={clean} onChange={(event) => setClean(event.target.checked)} />
								Clean
							</label>
						</div>
						<div className="flex items-center gap-2">
							<Button size="sm" onClick={handleMaterialize} disabled={selected.length === 0 || isMaterializing}>
								<Play className="w-4 h-4 mr-2" />
								Materialize
							</Button>
							<CopyButton text={`asp run ${selected.join(',')}`} label="asp run" />
						</div>
						{outputDir && (
							<div className="flex items-center gap-2">
								<CopyButton text={`claude --plugin-dir ${outputDir}`} label="claude" />
								<Button size="sm" variant="outline" onClick={handleStartTerminal}>
									<TerminalIcon className="w-4 h-4 mr-2" />
									Terminal
								</Button>
							</div>
						)}
					</div>
				</div>
			</div>

			{terminalSessionId && (
				<div className="pane-surface h-[420px]">
					<div className="pane-header">Embedded Terminal</div>
					<div className="h-[360px]">
						<TerminalPane sessionId={terminalSessionId} />
					</div>
				</div>
			)}
		</div>
	);
}

function DiffView({ item, resolved }: { item: ResolvedMergeItem<ResolvedItem>; resolved: ResolvedMerge }) {
	const conflict = resolved.conflicts.find((conf) => conf.name === item.item.name && conf.kind === item.item.kind);
	if (!conflict) return <div className="text-xs text-muted-foreground">No diff (no conflict).</div>;
	const candidates = (resolved[item.item.kind === 'skill' ? 'skills' : item.item.kind === 'hook' ? 'hooks' : item.item.kind === 'tool' ? 'tools' : 'commands'] as ResolvedMergeItem<ResolvedItem>[]) || [];
	const sources = candidates.filter((candidate) => candidate.item.name === item.item.name);
	if (sources.length < 2) return <div className="text-xs text-muted-foreground">No diff candidates.</div>;
	const winner = sources.find((source) => source.source === conflict.winner) ?? sources[0];
	const runnerUp = sources.find((source) => source.source !== conflict.winner) ?? sources[1];

	const winnerContent = getContent(winner.item);
	const runnerContent = getContent(runnerUp.item);
	const diff = diffLines(runnerContent, winnerContent);

	return (
		<div className="border border-border rounded-lg p-3 bg-muted/20">
			<div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Diff (runner-up → winner)</div>
			<pre className="text-[11px] font-mono max-h-48 overflow-y-auto">
				{diff.map((part, index) => (
					<span
						key={`${part.added}-${part.removed}-${index}`}
						className={part.added ? 'text-status-healthy' : part.removed ? 'text-status-error' : 'text-muted-foreground'}
					>
						{part.value}
					</span>
				))}
			</pre>
		</div>
	);
}

function getContent(item: ResolvedItem): string {
	if (item.kind === 'skill' || item.kind === 'command') return item.markdown;
	if (item.kind === 'hook' || item.kind === 'tool') return item.typescript;
	return '';
}

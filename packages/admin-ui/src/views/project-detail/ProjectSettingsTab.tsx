import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation, useApiQuery } from '@/hooks';
import { getHarnessCapabilities, updateProject } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { ProjectDetail, SessionBackendKind } from '@/types/api';
import { Loader2, Save, Settings, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

interface ProjectSettingsTabProps {
	project: ProjectDetail;
	onUpdated: () => void;
	autoEdit?: boolean;
}

export function ProjectSettingsTab({ project, onUpdated, autoEdit }: ProjectSettingsTabProps) {
	const toast = useToast();
	const [isEditing, setIsEditing] = useState(false);
	const [hasInitialized, setHasInitialized] = useState(false);
	const [editForm, setEditForm] = useState({
		rootDir: '',
		backendKind: 'asp' as SessionBackendKind,
		harness: '',
		model: '',
		aspTarget: '',
		playbackRecordingId: '',
		playbackSpeed: '',
		playbackMaxDelayMs: '',
		playbackLoop: false,
		policyMode: 'allow-all' as 'allow-all' | 'ask' | 'custom',
		allowTools: '',
	});

	const startEditing = useCallback(() => {
		const allowTools = project.permissionPolicy?.alwaysAllowTools ?? ['*'];
		const policyMode = allowTools.includes('*')
			? 'allow-all'
			: allowTools.length === 0
				? 'ask'
				: 'custom';
		setEditForm({
			rootDir: project.rootDir,
			backendKind: project.sessionBackend?.kind || 'asp',
			harness: project.sessionBackend?.kind === 'asp' ? project.sessionBackend.harness : '',
			model: project.sessionBackend?.kind === 'asp' ? project.sessionBackend.model || '' : '',
			aspTarget:
				project.sessionBackend?.kind === 'asp' ? project.sessionBackend.aspTarget || '' : '',
			playbackRecordingId:
				project.sessionBackend?.kind === 'playback' ? project.sessionBackend.recordingId : '',
			playbackSpeed:
				project.sessionBackend?.kind === 'playback' && project.sessionBackend.speed !== undefined
					? String(project.sessionBackend.speed)
					: '',
			playbackMaxDelayMs:
				project.sessionBackend?.kind === 'playback' &&
				project.sessionBackend.maxDelayMs !== undefined
					? String(project.sessionBackend.maxDelayMs)
					: '',
			playbackLoop:
				project.sessionBackend?.kind === 'playback' ? !!project.sessionBackend.loop : false,
			policyMode,
			allowTools: allowTools.filter((tool) => tool !== '*').join(', '),
		});
		setIsEditing(true);
	}, [project]);

	const { data: capabilities } = useApiQuery(
		['harness-capabilities'],
		() => getHarnessCapabilities(),
		{ enabled: isEditing },
	);

	useEffect(() => {
		if (autoEdit && !hasInitialized) {
			startEditing();
			setHasInitialized(true);
		}
	}, [autoEdit, hasInitialized, startEditing]);

	useEffect(() => {
		if (!isEditing || editForm.backendKind !== 'asp') return;
		if (editForm.harness) return;
		const defaultHarness = capabilities?.harnesses?.[0]?.id;
		if (defaultHarness) {
			setEditForm((prev) => ({ ...prev, harness: defaultHarness }));
		}
	}, [capabilities, editForm.backendKind, editForm.harness, isEditing]);

	const { mutate: doUpdateProject, isPending: isUpdating } = useApiMutation(
		(updates: Parameters<typeof updateProject>[1]) => updateProject(project.projectId, updates),
	);

	const handleSave = async () => {
		try {
			if (editForm.backendKind === 'asp' && !editForm.harness) {
				toast.error('Harness is required for ASP sessions');
				return;
			}
			if (editForm.backendKind === 'asp' && !editForm.aspTarget.trim()) {
				toast.error('ASP target is required for ASP sessions');
				return;
			}
			if (editForm.backendKind === 'playback' && !editForm.playbackRecordingId) {
				toast.error('Recording ID is required for playback sessions');
				return;
			}

			const harnessSpec = capabilities?.harnesses?.find((entry) => entry.id === editForm.harness);
			if (editForm.backendKind === 'asp' && capabilities && !harnessSpec) {
				toast.error('Selected harness is not supported by this ASP instance');
				return;
			}
			if (
				editForm.backendKind === 'asp' &&
				editForm.model &&
				harnessSpec &&
				!harnessSpec.models.includes(editForm.model)
			) {
				toast.error('Selected model is not supported by the chosen harness');
				return;
			}

			const parsedTools = editForm.allowTools
				.split(/[\n,]/)
				.map((tool) => tool.trim())
				.filter(Boolean);
			const permissionPolicy =
				editForm.policyMode === 'allow-all'
					? { alwaysAllowTools: ['*'] }
					: editForm.policyMode === 'ask'
						? { alwaysAllowTools: [] }
						: { alwaysAllowTools: parsedTools };

			const sessionBackend =
				editForm.backendKind === 'asp'
					? {
							kind: 'asp' as const,
							harness: editForm.harness,
							model: editForm.model || undefined,
							aspTarget: editForm.aspTarget.trim(),
						}
					: editForm.backendKind === 'playback'
						? {
								kind: 'playback' as const,
								recordingId: editForm.playbackRecordingId,
								speed: editForm.playbackSpeed ? Number(editForm.playbackSpeed) : undefined,
								maxDelayMs: editForm.playbackMaxDelayMs
									? Number(editForm.playbackMaxDelayMs)
									: undefined,
								loop: editForm.playbackLoop,
							}
						: { kind: 'mock' as const };

			await doUpdateProject({
				rootDir: editForm.rootDir,
				sessionBackend,
				permissionPolicy,
			});
			toast.success('Project updated');
			setIsEditing(false);
			onUpdated();
		} catch (err) {
			toast.error('Failed to update space', err instanceof Error ? err.message : undefined);
		}
	};

	return (
		<div className="max-w-2xl space-y-6">
			<div>
				<label className="block text-sm font-medium mb-2">Root Directory</label>
				<input
					type="text"
					value={editForm.rootDir}
					onChange={(e) => setEditForm({ ...editForm, rootDir: e.target.value })}
					className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
					disabled={!isEditing}
				/>
			</div>

			<div>
				<label className="block text-sm font-medium mb-2">Session Backend</label>
				<select
					value={editForm.backendKind}
					onChange={(e) =>
						setEditForm({ ...editForm, backendKind: e.target.value as SessionBackendKind })
					}
					className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
					disabled={!isEditing}
				>
					<option value="asp">asp</option>
					<option value="mock">mock</option>
					<option value="playback">playback</option>
				</select>
			</div>

			{editForm.backendKind === 'asp' && (
				<div className="space-y-4">
					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Harness</label>
							<input
								type="text"
								list="asp-harness-options"
								value={editForm.harness}
								onChange={(e) => setEditForm({ ...editForm, harness: e.target.value })}
								placeholder="agent-sdk"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
							{capabilities?.harnesses?.length ? (
								<datalist id="asp-harness-options">
									{capabilities.harnesses.map((entry) => (
										<option key={entry.id} value={entry.id} />
									))}
								</datalist>
							) : null}
							{capabilities &&
								editForm.harness &&
								!capabilities.harnesses.some((entry) => entry.id === editForm.harness) && (
									<p className="text-xs text-status-error mt-1">
										Harness not available on this ASP instance.
									</p>
								)}
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">ASP Target</label>
							<input
								type="text"
								value={editForm.aspTarget}
								onChange={(e) => setEditForm({ ...editForm, aspTarget: e.target.value })}
								placeholder="dev"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Model</label>
							<input
								type="text"
								list="asp-model-options"
								value={editForm.model}
								onChange={(e) => setEditForm({ ...editForm, model: e.target.value })}
								placeholder="opus"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
							{capabilities?.harnesses ? (
								<datalist id="asp-model-options">
									{capabilities.harnesses
										.find((entry) => entry.id === editForm.harness)
										?.models.map((model) => <option key={model} value={model} />) ?? null}
								</datalist>
							) : null}
							{capabilities &&
								editForm.model &&
								capabilities.harnesses
									.find((entry) => entry.id === editForm.harness)
									?.models.includes(editForm.model) === false && (
									<p className="text-xs text-status-error mt-1">
										Model not supported for this harness.
									</p>
								)}
						</div>
					</div>
					<p className="text-xs text-muted-foreground">
						Harness picks the ASP runtime; model must be supported by the selected harness.
					</p>
				</div>
			)}

			{editForm.backendKind === 'playback' && (
				<div className="space-y-4">
					<div>
						<label className="block text-sm font-medium mb-2">Recording ID</label>
						<input
							type="text"
							value={editForm.playbackRecordingId}
							onChange={(e) => setEditForm({ ...editForm, playbackRecordingId: e.target.value })}
							placeholder="recording-123"
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							disabled={!isEditing}
						/>
					</div>
					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Speed</label>
							<input
								type="number"
								min="0.1"
								step="0.1"
								value={editForm.playbackSpeed}
								onChange={(e) => setEditForm({ ...editForm, playbackSpeed: e.target.value })}
								placeholder="1"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Max Delay (ms)</label>
							<input
								type="number"
								min="0"
								step="100"
								value={editForm.playbackMaxDelayMs}
								onChange={(e) => setEditForm({ ...editForm, playbackMaxDelayMs: e.target.value })}
								placeholder="0"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
						</div>
					</div>
					<label className="inline-flex items-center gap-2 text-sm">
						<input
							type="checkbox"
							checked={editForm.playbackLoop}
							onChange={(e) => setEditForm({ ...editForm, playbackLoop: e.target.checked })}
							disabled={!isEditing}
						/>
						Loop playback
					</label>
				</div>
			)}

			<div>
				<label className="block text-sm font-medium mb-2">Tool Policy</label>
				<div className="grid grid-cols-1 md:grid-cols-3 gap-2">
					{(['allow-all', 'ask', 'custom'] as const).map((mode) => (
						<button
							key={mode}
							type="button"
							onClick={() => setEditForm({ ...editForm, policyMode: mode })}
							disabled={!isEditing}
							className={cn(
								'px-3 py-2 rounded-md border text-xs uppercase tracking-wider transition-colors',
								editForm.policyMode === mode
									? 'border-primary bg-primary/10 text-primary'
									: 'border-border text-muted-foreground hover:bg-muted/30',
							)}
						>
							{mode === 'allow-all' ? 'Allow All' : mode === 'ask' ? 'Ask' : 'Custom'}
						</button>
					))}
				</div>

				{editForm.policyMode === 'custom' && (
					<div className="mt-3 space-y-2">
						<textarea
							value={editForm.allowTools}
							onChange={(e) => setEditForm({ ...editForm, allowTools: e.target.value })}
							placeholder="tool-a, tool-b"
							rows={3}
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono resize-none"
							disabled={!isEditing}
						/>
						<p className="text-xs text-muted-foreground">
							Comma or newline separated allowlist. Leave empty to require approval for all tools.
						</p>
					</div>
				)}
			</div>

			<div className="flex justify-end gap-3 pt-4 border-t border-border">
				{isEditing ? (
					<>
						<Button variant="outline" onClick={() => setIsEditing(false)}>
							<X className="w-4 h-4 mr-2" />
							Cancel
						</Button>
						<Button onClick={handleSave} disabled={isUpdating}>
							{isUpdating ? (
								<Loader2 className="w-4 h-4 mr-2 animate-spin" />
							) : (
								<Save className="w-4 h-4 mr-2" />
							)}
							Save Changes
						</Button>
					</>
				) : (
					<Button onClick={startEditing}>
						<Settings className="w-4 h-4 mr-2" />
						Edit Settings
					</Button>
				)}
			</div>
		</div>
	);
}

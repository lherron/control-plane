import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation } from '@/hooks';
import { updateProject } from '@/lib/api-client';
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
		backendKind: 'pi' as SessionBackendKind,
		model: '',
		provider: '',
		systemPrompt: '',
		codeSource: 'injected' as 'injected' | 'materialized',
		materializedDir: '',
		materializedCwd: 'project' as 'project' | 'materialized',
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
			backendKind: project.sessionBackend?.kind || 'pi',
			model:
				project.sessionBackend?.kind === 'pi' || project.sessionBackend?.kind === 'agent-sdk'
					? project.sessionBackend.model || ''
					: '',
			provider: project.sessionBackend?.kind === 'pi' ? project.sessionBackend.provider || '' : '',
			systemPrompt:
				project.sessionBackend?.kind === 'pi' ? project.sessionBackend.systemPrompt || '' : '',
			codeSource:
				project.sessionBackend?.kind === 'pi'
					? project.sessionBackend.codeSource || 'injected'
					: 'injected',
			materializedDir:
				project.sessionBackend?.kind === 'pi' ? project.sessionBackend.materializedDir || '' : '',
			materializedCwd:
				project.sessionBackend?.kind === 'pi'
					? project.sessionBackend.materializedCwd || 'project'
					: 'project',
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

	useEffect(() => {
		if (autoEdit && !hasInitialized) {
			startEditing();
			setHasInitialized(true);
		}
	}, [autoEdit, hasInitialized, startEditing]);

	const { mutate: doUpdateProject, isPending: isUpdating } = useApiMutation(
		(updates: Parameters<typeof updateProject>[1]) => updateProject(project.projectId, updates),
	);

	const handleSave = async () => {
		try {
			if (editForm.backendKind === 'playback' && !editForm.playbackRecordingId) {
				toast.error('Recording ID is required for playback sessions');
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
				editForm.backendKind === 'pi'
					? {
							kind: 'pi' as const,
							model: editForm.model || undefined,
							provider: editForm.provider || undefined,
							systemPrompt: editForm.systemPrompt || undefined,
							codeSource: editForm.codeSource,
							materializedDir: editForm.materializedDir || undefined,
							materializedCwd: editForm.materializedCwd,
						}
					: editForm.backendKind === 'agent-sdk'
						? {
								kind: 'agent-sdk' as const,
								model: editForm.model || undefined,
							}
						: editForm.backendKind === 'agent-sdk-session'
							? {
									kind: 'agent-sdk-session' as const,
									model: editForm.model || undefined,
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
					<option value="pi">pi</option>
					<option value="agent-sdk">agent-sdk</option>
					<option value="agent-sdk-session">agent-sdk-session</option>
					<option value="mock">mock</option>
					<option value="playback">playback</option>
				</select>
			</div>

			{editForm.backendKind === 'pi' && (
				<>
					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Model</label>
							<input
								type="text"
								value={editForm.model}
								onChange={(e) => setEditForm({ ...editForm, model: e.target.value })}
								placeholder="claude-sonnet-4-20250514"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Provider</label>
							<input
								type="text"
								value={editForm.provider}
								onChange={(e) => setEditForm({ ...editForm, provider: e.target.value })}
								placeholder="anthropic"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								disabled={!isEditing}
							/>
						</div>
					</div>

					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Code Source</label>
							<select
								value={editForm.codeSource}
								onChange={(e) =>
									setEditForm({
										...editForm,
										codeSource: e.target.value as 'injected' | 'materialized',
									})
								}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
								disabled={!isEditing}
							>
								<option value="injected">injected</option>
								<option value="materialized">materialized</option>
							</select>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Materialized CWD</label>
							<select
								value={editForm.materializedCwd}
								onChange={(e) =>
									setEditForm({
										...editForm,
										materializedCwd: e.target.value as 'project' | 'materialized',
									})
								}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
								disabled={!isEditing}
							>
								<option value="project">project</option>
								<option value="materialized">materialized</option>
							</select>
						</div>
					</div>

					<div>
						<label className="block text-sm font-medium mb-2">Materialized Directory</label>
						<input
							type="text"
							value={editForm.materializedDir}
							onChange={(e) => setEditForm({ ...editForm, materializedDir: e.target.value })}
							placeholder="/path/to/materialized"
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							disabled={!isEditing}
						/>
						<p className="text-xs text-muted-foreground mt-1">
							Leave empty to use the default materialized path in the state dir.
						</p>
					</div>

					<div>
						<label className="block text-sm font-medium mb-2">System Prompt</label>
						<textarea
							value={editForm.systemPrompt}
							onChange={(e) => setEditForm({ ...editForm, systemPrompt: e.target.value })}
							placeholder="Optional system prompt for sessions..."
							rows={4}
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring resize-none"
							disabled={!isEditing}
						/>
					</div>
				</>
			)}

			{(editForm.backendKind === 'agent-sdk' || editForm.backendKind === 'agent-sdk-session') && (
				<div>
					<label className="block text-sm font-medium mb-2">Model</label>
					<select
						value={editForm.model}
						onChange={(e) => setEditForm({ ...editForm, model: e.target.value })}
						className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
						disabled={!isEditing}
					>
						<option value="">inherit</option>
						<option value="haiku">haiku</option>
						<option value="sonnet">sonnet</option>
						<option value="opus">opus</option>
						<option value="opus-4-5">opus-4-5</option>
					</select>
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

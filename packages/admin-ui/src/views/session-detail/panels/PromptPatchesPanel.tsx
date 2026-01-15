import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation, useApiQuery } from '@/hooks';
import { ApiError, applyPromptPatch, deletePromptPatch, listPromptPatches } from '@/lib/api-client';
import type { PromptPatch, PromptPatchResult } from '@/types/api';
import { Loader2, Plus, Wand2, X } from 'lucide-react';
import { useState } from 'react';

interface PromptPatchesPanelProps {
	sessionId: string;
}

export function PromptPatchesPanel({ sessionId }: PromptPatchesPanelProps) {
	const toast = useToast();
	const [showModal, setShowModal] = useState(false);
	const {
		data: patches,
		isLoading,
		error,
		refetch,
	} = useApiQuery(['session-prompt-patches', sessionId], () => listPromptPatches(sessionId), {
		enabled: !!sessionId,
		refetchInterval: 15000,
	});
	const { mutate: doDelete } = useApiMutation((patchId: string) =>
		deletePromptPatch(sessionId, patchId),
	);

	const handleDelete = async (patchId: string) => {
		try {
			await doDelete(patchId);
			toast.success('Patch removed');
			refetch();
		} catch (err) {
			toast.error('Failed to remove patch', err instanceof Error ? err.message : undefined);
		}
	};

	const showError =
		error instanceof ApiError && error.isNotFound
			? 'Prompt patches not supported on this backend.'
			: error?.message;

	return (
		<div className="rounded-lg border border-border bg-card p-4 space-y-4">
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2 text-muted-foreground">
					<Wand2 className="w-4 h-4 text-primary" />
					<span className="text-xs uppercase tracking-wider">Prompt Patches</span>
				</div>
				<Button size="sm" onClick={() => setShowModal(true)}>
					<Plus className="w-4 h-4 mr-2" />
					Apply Patch
				</Button>
			</div>

			{showError && (
				<div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
					{showError}
				</div>
			)}

			{!showError && (isLoading || !patches) && (
				<div className="text-xs text-muted-foreground">Loading patches...</div>
			)}

			{!showError && patches && patches.length === 0 && (
				<div className="text-xs text-muted-foreground">No active patches.</div>
			)}

			{!showError && patches && patches.length > 0 && (
				<div className="space-y-2">
					{patches.map((patch) => (
						<div
							key={patch.patchId}
							className="rounded-md border border-border bg-muted/20 p-3 text-xs"
						>
							<div className="flex items-center justify-between">
								<span className="font-mono">{patch.type}</span>
								<span className="text-muted-foreground">{patch.scope}</span>
							</div>
							<div className="text-muted-foreground mt-1">
								Target: {patch.target ?? 'composedPrompt'} - Actor: {patch.actor}
							</div>
							<div className="text-muted-foreground mt-1">Reason: {patch.reason}</div>
							<div className="flex justify-end mt-3">
								<Button variant="outline" size="sm" onClick={() => handleDelete(patch.patchId)}>
									Remove
								</Button>
							</div>
						</div>
					))}
				</div>
			)}

			{showModal && (
				<ApplyPatchModal
					sessionId={sessionId}
					onClose={() => setShowModal(false)}
					onSuccess={() => {
						setShowModal(false);
						refetch();
					}}
				/>
			)}
		</div>
	);
}

function ApplyPatchModal({
	sessionId,
	onClose,
	onSuccess,
}: {
	sessionId: string;
	onClose: () => void;
	onSuccess: () => void;
}) {
	const toast = useToast();
	const [type, setType] = useState<PromptPatch['type']>('append');
	const [target, setTarget] = useState<PromptPatch['target']>('composedPrompt');
	const [content, setContent] = useState('');
	const [pattern, setPattern] = useState('');
	const [replacement, setReplacement] = useState('');
	const [section, setSection] = useState('');
	const [scope, setScope] = useState<PromptPatch['scope']>('session');
	const [ttl, setTtl] = useState('');
	const [reason, setReason] = useState('manual patch');
	const [userPrompt, setUserPrompt] = useState('');
	const [preview, setPreview] = useState<PromptPatchResult | null>(null);

	const { mutate: doApply, isPending } = useApiMutation((payload: PromptPatch) =>
		applyPromptPatch(sessionId, payload),
	);

	const handleSubmit = async () => {
		try {
			const payload: PromptPatch = {
				type,
				target,
				content: content || undefined,
				pattern: pattern || undefined,
				replacement: replacement || undefined,
				section: section || undefined,
				scope,
				ttl: ttl ? Number(ttl) : undefined,
				reason,
				actor: 'admin-ui',
				...(userPrompt ? { userPrompt } : {}),
			};
			const result = await doApply(payload);
			if (result) {
				setPreview(result);
				toast.success('Patch applied');
				onSuccess();
			}
		} catch (err) {
			toast.error('Failed to apply patch', err instanceof Error ? err.message : undefined);
		}
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
				<div className="p-6 border-b border-border flex items-center justify-between">
					<div>
						<h2 className="text-lg font-semibold">Apply Prompt Patch</h2>
						<p className="text-xs text-muted-foreground mt-1">Session {sessionId}</p>
					</div>
					<Button variant="ghost" size="icon" onClick={onClose}>
						<X className="w-4 h-4" />
					</Button>
				</div>
				<div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
					<div className="grid grid-cols-1 md:grid-cols-3 gap-3">
						<div>
							<label className="block text-sm font-medium mb-2">Type</label>
							<select
								value={type}
								onChange={(e) => setType(e.target.value as PromptPatch['type'])}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							>
								{['append', 'prepend', 'replace', 'section-replace', 'regex'].map((value) => (
									<option key={value} value={value}>
										{value}
									</option>
								))}
							</select>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Target</label>
							<select
								value={target}
								onChange={(e) => setTarget(e.target.value as PromptPatch['target'])}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							>
								{['basePrompt', 'contextFiles', 'skills', 'composedPrompt', 'userPrompt'].map(
									(value) => (
										<option key={value} value={value}>
											{value}
										</option>
									),
								)}
							</select>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Scope</label>
							<select
								value={scope}
								onChange={(e) => setScope(e.target.value as PromptPatch['scope'])}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							>
								<option value="run">run</option>
								<option value="session">session</option>
							</select>
						</div>
					</div>

					{type === 'section-replace' && (
						<div>
							<label className="block text-sm font-medium mb-2">Section</label>
							<input
								value={section}
								onChange={(e) => setSection(e.target.value)}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							/>
						</div>
					)}

					{type === 'regex' && (
						<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
							<div>
								<label className="block text-sm font-medium mb-2">Pattern</label>
								<input
									value={pattern}
									onChange={(e) => setPattern(e.target.value)}
									className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								/>
							</div>
							<div>
								<label className="block text-sm font-medium mb-2">Replacement</label>
								<input
									value={replacement}
									onChange={(e) => setReplacement(e.target.value)}
									className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
								/>
							</div>
						</div>
					)}

					{(type === 'append' ||
						type === 'prepend' ||
						type === 'replace' ||
						type === 'section-replace') && (
						<div>
							<label className="block text-sm font-medium mb-2">Content</label>
							<textarea
								value={content}
								onChange={(e) => setContent(e.target.value)}
								rows={6}
								className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
					)}

					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">TTL (seconds)</label>
							<input
								value={ttl}
								onChange={(e) => setTtl(e.target.value)}
								placeholder="3600"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Reason</label>
							<input
								value={reason}
								onChange={(e) => setReason(e.target.value)}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							/>
						</div>
					</div>

					<div>
						<label className="block text-sm font-medium mb-2">User Prompt (optional preview)</label>
						<textarea
							value={userPrompt}
							onChange={(e) => setUserPrompt(e.target.value)}
							rows={3}
							className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					</div>

					{preview && (
						<div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
							<div className="text-muted-foreground uppercase tracking-wider">Token delta</div>
							<div className="font-mono text-sm">{preview.tokenDelta}</div>
						</div>
					)}
				</div>
				<div className="p-6 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={isPending}>
						{isPending ? (
							<Loader2 className="w-4 h-4 animate-spin" />
						) : (
							<Wand2 className="w-4 h-4" />
						)}
						Apply
					</Button>
				</div>
			</div>
		</div>
	);
}

import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation, useApiQuery } from '@/hooks';
import { ApiError, createInjection, deleteInjection, listInjections } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { Layers, Loader2, Plus, X } from 'lucide-react';
import { useState } from 'react';

interface InjectionsPanelProps {
	sessionId: string;
}

export function InjectionsPanel({ sessionId }: InjectionsPanelProps) {
	const toast = useToast();
	const [showInjectModal, setShowInjectModal] = useState(false);
	const {
		data: injections,
		isLoading,
		error,
		refetch,
	} = useApiQuery(['session-injections', sessionId], () => listInjections(sessionId), {
		enabled: !!sessionId,
		refetchInterval: 15000,
	});
	const { mutate: doDelete } = useApiMutation((injectionId: string) =>
		deleteInjection(sessionId, injectionId),
	);

	const handleDelete = async (injectionId: string) => {
		try {
			await doDelete(injectionId);
			toast.success('Injection removed');
			refetch();
		} catch (err) {
			toast.error('Failed to remove injection', err instanceof Error ? err.message : undefined);
		}
	};

	const showError =
		error instanceof ApiError && error.isNotFound
			? 'Injections not supported on this backend.'
			: error?.message;

	return (
		<div className="rounded-lg border border-border bg-card p-4 space-y-4">
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2 text-muted-foreground">
					<Layers className="w-4 h-4 text-primary" />
					<span className="text-xs uppercase tracking-wider">Active Injections</span>
				</div>
				<Button size="sm" onClick={() => setShowInjectModal(true)}>
					<Plus className="w-4 h-4 mr-2" />
					Inject Code
				</Button>
			</div>

			{showError && (
				<div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
					{showError}
				</div>
			)}

			{!showError && (isLoading || !injections) && (
				<div className="text-xs text-muted-foreground">Loading injections...</div>
			)}

			{!showError && injections && injections.length === 0 && (
				<div className="text-xs text-muted-foreground">No active injections.</div>
			)}

			{!showError && injections && injections.length > 0 && (
				<div className="space-y-2">
					{injections.map((entry) => (
						<details
							key={entry.injectionId}
							className="rounded-md border border-border bg-muted/20 p-3"
						>
							<summary className="cursor-pointer flex items-center justify-between gap-3 text-xs">
								<div className="flex items-center gap-2">
									<span className="font-mono">{entry.name}</span>
									<span className="uppercase tracking-wider text-muted-foreground">
										{entry.kind}
									</span>
								</div>
								<span className="text-muted-foreground">{entry.scope}</span>
							</summary>
							<div className="mt-3 space-y-2 text-xs text-muted-foreground">
								<div>Actor: {entry.actor}</div>
								{entry.expiresAt && (
									<div>Expires: {new Date(entry.expiresAt).toLocaleString()}</div>
								)}
								<pre className="mt-2 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-48 overflow-auto">
									{entry.kind === 'skill'
										? entry.markdown
										: entry.kind === 'hook'
											? entry.typescript
											: JSON.stringify(
													{ schema: entry.schema, typescript: entry.typescript },
													null,
													2,
												)}
								</pre>
								<div className="flex justify-end">
									<Button
										variant="outline"
										size="sm"
										onClick={() => handleDelete(entry.injectionId)}
									>
										Remove
									</Button>
								</div>
							</div>
						</details>
					))}
				</div>
			)}

			{showInjectModal && (
				<InjectCodeModal
					sessionId={sessionId}
					onClose={() => setShowInjectModal(false)}
					onSuccess={() => {
						setShowInjectModal(false);
						refetch();
					}}
				/>
			)}
		</div>
	);
}

function InjectCodeModal({
	sessionId,
	onClose,
	onSuccess,
}: {
	sessionId: string;
	onClose: () => void;
	onSuccess: () => void;
}) {
	const toast = useToast();
	const [kind, setKind] = useState<'skill' | 'hook' | 'tool'>('skill');
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [events, setEvents] = useState('');
	const [schemaText, setSchemaText] = useState('{ "type": "object" }');
	const [typescript, setTypescript] = useState('export default function() {\n\t// TODO\n}\n');
	const [markdown, setMarkdown] = useState(
		'---\nname: new-skill\ndescription: New skill\n---\n\n# New Skill\n',
	);
	const [scope, setScope] = useState<'run' | 'session'>('session');
	const [ttl, setTtl] = useState('');
	const [reason, setReason] = useState('manual injection');

	const { mutate: doInject, isPending } = useApiMutation(
		(payload: Parameters<typeof createInjection>[1]) => createInjection(sessionId, payload),
	);

	const handleSubmit = async () => {
		try {
			if (!name.trim()) {
				toast.error('Name is required');
				return;
			}
			const payload: Parameters<typeof createInjection>[1] =
				kind === 'skill'
					? {
							kind: 'skill' as const,
							name,
							description: description || 'Skill',
							markdown,
							scope,
							ttl: ttl ? Number(ttl) : undefined,
							reason,
							actor: 'admin-ui',
						}
					: kind === 'hook'
						? {
								kind: 'hook' as const,
								name,
								events: events
									.split(/[,\n]/)
									.map((v) => v.trim())
									.filter(Boolean),
								typescript,
								scope,
								ttl: ttl ? Number(ttl) : undefined,
								reason,
								actor: 'admin-ui',
							}
						: {
								kind: 'tool' as const,
								name,
								description: description || 'Tool',
								schema: JSON.parse(schemaText || '{}'),
								typescript,
								scope,
								ttl: ttl ? Number(ttl) : undefined,
								reason,
								actor: 'admin-ui',
							};

			await doInject(payload);
			toast.success('Injection created');
			onSuccess();
		} catch (err) {
			toast.error('Failed to inject code', err instanceof Error ? err.message : undefined);
		}
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
				<div className="p-6 border-b border-border flex items-center justify-between">
					<div>
						<h2 className="text-lg font-semibold">Inject Code</h2>
						<p className="text-xs text-muted-foreground mt-1">Session {sessionId}</p>
					</div>
					<Button variant="ghost" size="icon" onClick={onClose}>
						<X className="w-4 h-4" />
					</Button>
				</div>
				<div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
					<div className="grid grid-cols-1 md:grid-cols-3 gap-3">
						{(['skill', 'hook', 'tool'] as const).map((value) => (
							<button
								key={value}
								type="button"
								onClick={() => setKind(value)}
								className={cn(
									'px-3 py-2 rounded-md border text-xs uppercase tracking-wider',
									kind === value
										? 'border-primary bg-primary/10 text-primary'
										: 'border-border text-muted-foreground',
								)}
							>
								{value}
							</button>
						))}
					</div>

					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Name</label>
							<input
								value={name}
								onChange={(e) => setName(e.target.value)}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
						<div>
							<label className="block text-sm font-medium mb-2">Scope</label>
							<select
								value={scope}
								onChange={(e) => setScope(e.target.value as 'run' | 'session')}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							>
								<option value="run">run</option>
								<option value="session">session</option>
							</select>
						</div>
					</div>

					{(kind === 'skill' || kind === 'tool') && (
						<div>
							<label className="block text-sm font-medium mb-2">Description</label>
							<input
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							/>
						</div>
					)}

					{kind === 'hook' && (
						<div>
							<label className="block text-sm font-medium mb-2">Events</label>
							<input
								value={events}
								onChange={(e) => setEvents(e.target.value)}
								placeholder="tool_call, tool_result"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
					)}

					{kind === 'tool' && (
						<div>
							<label className="block text-sm font-medium mb-2">Schema (JSON)</label>
							<textarea
								value={schemaText}
								onChange={(e) => setSchemaText(e.target.value)}
								rows={6}
								className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
					)}

					<div>
						<label className="block text-sm font-medium mb-2">
							{kind === 'skill' ? 'SKILL.md' : 'TypeScript'}
						</label>
						<textarea
							value={kind === 'skill' ? markdown : typescript}
							onChange={(e) =>
								kind === 'skill' ? setMarkdown(e.target.value) : setTypescript(e.target.value)
							}
							rows={10}
							className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					</div>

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
				</div>

				<div className="p-6 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={isPending}>
						{isPending ? (
							<Loader2 className="w-4 h-4 animate-spin" />
						) : (
							<Plus className="w-4 h-4" />
						)}
						Inject
					</Button>
				</div>
			</div>
		</div>
	);
}

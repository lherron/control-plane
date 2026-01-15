import { Button } from '@/components/ui/button';
import { type Column, DataTable } from '@/components/ui/data-table';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation } from '@/hooks';
import { createBinding, deleteBinding } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { Binding } from '@/types/api';
import { Link2, Loader2, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';

interface ProjectBindingsTabProps {
	projectId: string;
	bindings: Binding[];
	formatTime: (value: string | number) => string;
	onUpdated: () => void;
}

export function ProjectBindingsTab({
	projectId,
	bindings,
	formatTime,
	onUpdated,
}: ProjectBindingsTabProps) {
	const toast = useToast();
	const [showAddBindingModal, setShowAddBindingModal] = useState(false);
	const [deleteBindingTarget, setDeleteBindingTarget] = useState<Binding | null>(null);

	const { mutate: doCreateBinding, isPending: isCreatingBinding } = useApiMutation(createBinding);
	const { mutate: doDeleteBinding, isPending: isDeletingBinding } = useApiMutation(
		(bindingId: string) => deleteBinding(bindingId),
	);

	const handleDeleteBinding = async () => {
		if (!deleteBindingTarget) return;
		try {
			await doDeleteBinding(deleteBindingTarget.bindingId);
			toast.success('Binding deleted');
			setDeleteBindingTarget(null);
			onUpdated();
		} catch (err) {
			toast.error('Failed to delete binding', err instanceof Error ? err.message : undefined);
		}
	};

	const bindingColumns: Column<Binding>[] = [
		{
			key: 'bindingId',
			header: 'Binding ID',
			render: (binding) => <span className="font-mono text-xs">{binding.bindingId}</span>,
		},
		{
			key: 'gatewayId',
			header: 'Gateway',
			render: (binding) => (
				<span className="font-mono text-sm text-primary">{binding.gatewayId}</span>
			),
		},
		{
			key: 'conversation.kind',
			header: 'Type',
			render: (binding) => (
				<span
					className={cn(
						'px-2 py-0.5 rounded text-xs font-medium',
						binding.conversation.kind === 'discord' && 'bg-indigo-500/10 text-indigo-400',
						binding.conversation.kind === 'terminal' && 'bg-green-500/10 text-green-400',
						binding.conversation.kind === 'web' && 'bg-blue-500/10 text-blue-400',
					)}
				>
					{binding.conversation.kind}
				</span>
			),
		},
		{
			key: 'createdAt',
			header: 'Created',
			render: (binding) => (
				<span className="text-xs text-muted-foreground">{formatTime(binding.createdAt)}</span>
			),
		},
		{
			key: 'actions',
			header: '',
			className: 'w-10',
			render: (binding) => (
				<Button
					variant="ghost"
					size="icon"
					className="h-8 w-8 text-muted-foreground hover:text-status-error"
					onClick={() => setDeleteBindingTarget(binding)}
				>
					<Trash2 className="w-4 h-4" />
				</Button>
			),
		},
	];

	return (
		<div className="space-y-4">
			<div className="flex justify-end">
				<Button size="sm" onClick={() => setShowAddBindingModal(true)}>
					<Plus className="w-4 h-4 mr-2" />
					Add Binding
				</Button>
			</div>

			{bindings.length === 0 ? (
				<div className="rounded-lg border border-border bg-card p-12 text-center">
					<Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
					<h3 className="text-sm font-medium mb-1">No bindings</h3>
					<p className="text-xs text-muted-foreground mb-4">Bind this space to gateway channels</p>
					<Button size="sm" onClick={() => setShowAddBindingModal(true)}>
						<Plus className="w-4 h-4 mr-2" />
						Add Binding
					</Button>
				</div>
			) : (
				<DataTable columns={bindingColumns} data={bindings} keyExtractor={(b) => b.bindingId} />
			)}

			{deleteBindingTarget && (
				<div className="fixed inset-0 z-50 flex items-center justify-center">
					<div
						className="absolute inset-0 bg-background/80 backdrop-blur-sm"
						onClick={() => setDeleteBindingTarget(null)}
					/>
					<div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
						<div className="p-6">
							<h2 className="text-lg font-semibold">Delete Binding</h2>
							<p className="text-sm text-muted-foreground mt-2">
								Are you sure you want to delete binding{' '}
								<span className="font-mono text-foreground">{deleteBindingTarget.bindingId}</span>?
							</p>
						</div>
						<div className="p-6 border-t border-border flex justify-end gap-3">
							<Button variant="outline" onClick={() => setDeleteBindingTarget(null)}>
								Cancel
							</Button>
							<Button
								variant="destructive"
								onClick={handleDeleteBinding}
								disabled={isDeletingBinding}
							>
								{isDeletingBinding ? (
									<Loader2 className="w-4 h-4 mr-2 animate-spin" />
								) : (
									<Trash2 className="w-4 h-4 mr-2" />
								)}
								Delete
							</Button>
						</div>
					</div>
				</div>
			)}

			{showAddBindingModal && (
				<AddBindingModal
					projectId={projectId}
					onClose={() => setShowAddBindingModal(false)}
					onCreate={async (binding) => {
						try {
							await doCreateBinding(binding);
							toast.success('Binding created');
							setShowAddBindingModal(false);
							onUpdated();
						} catch (err) {
							toast.error(
								'Failed to create binding',
								err instanceof Error ? err.message : undefined,
							);
						}
					}}
					isCreating={isCreatingBinding}
				/>
			)}
		</div>
	);
}

function AddBindingModal({
	projectId,
	onClose,
	onCreate,
	isCreating,
}: {
	projectId: string;
	onClose: () => void;
	onCreate: (binding: Omit<Binding, 'bindingId' | 'createdAt'>) => void;
	isCreating: boolean;
}) {
	const [gatewayId, setGatewayId] = useState('');
	const [kind, setKind] = useState<'discord' | 'terminal' | 'web'>('discord');
	const [channelId, setChannelId] = useState('');

	const handleSubmit = () => {
		onCreate({
			projectId,
			gatewayId,
			conversation: {
				kind,
				channelId: channelId || undefined,
			},
		});
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
				<div className="p-6 border-b border-border">
					<h2 className="text-lg font-semibold">Add Binding</h2>
					<p className="text-sm text-muted-foreground mt-1">
						Bind <span className="font-mono text-primary">{projectId}</span> to a gateway channel
					</p>
				</div>

				<div className="p-6 space-y-4">
					<div>
						<label className="block text-sm font-medium mb-2">Gateway ID</label>
						<input
							type="text"
							value={gatewayId}
							onChange={(e) => setGatewayId(e.target.value)}
							placeholder="discord-main"
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					</div>

					<div>
						<label className="block text-sm font-medium mb-2">Conversation Type</label>
						<select
							value={kind}
							onChange={(e) => setKind(e.target.value as 'discord' | 'terminal' | 'web')}
							className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
						>
							<option value="discord">Discord</option>
							<option value="terminal">Terminal</option>
							<option value="web">Web</option>
						</select>
					</div>

					{kind === 'discord' && (
						<div>
							<label className="block text-sm font-medium mb-2">Channel ID</label>
							<input
								type="text"
								value={channelId}
								onChange={(e) => setChannelId(e.target.value)}
								placeholder="1234567890"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
					)}
				</div>

				<div className="p-6 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={isCreating}>
						{isCreating ? (
							<Loader2 className="w-4 h-4 mr-2 animate-spin" />
						) : (
							<Plus className="w-4 h-4 mr-2" />
						)}
						Create Binding
					</Button>
				</div>
			</div>
		</div>
	);
}

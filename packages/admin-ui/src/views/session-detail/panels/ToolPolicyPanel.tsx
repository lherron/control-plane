import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import { useApiMutation } from '@/hooks';
import { updateProject } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { ProjectConfig } from '@/types/api';
import { Loader2, Save, Shield } from 'lucide-react';
import { useEffect, useState } from 'react';

interface ToolPolicyPanelProps {
	project?: ProjectConfig | null;
	onUpdated: () => void;
}

export function ToolPolicyPanel({ project, onUpdated }: ToolPolicyPanelProps) {
	const toast = useToast();
	const [mode, setMode] = useState<'allow-all' | 'ask' | 'custom'>('allow-all');
	const [allowTools, setAllowTools] = useState('');

	const { mutate: doUpdate, isPending } = useApiMutation(
		(payload: { projectId: string; permissionPolicy: ProjectConfig['permissionPolicy'] }) =>
			updateProject(payload.projectId, { permissionPolicy: payload.permissionPolicy }),
	);

	useEffect(() => {
		if (!project) return;
		const tools = project.permissionPolicy?.alwaysAllowTools ?? ['*'];
		if (tools.includes('*')) {
			setMode('allow-all');
			setAllowTools('');
		} else if (tools.length === 0) {
			setMode('ask');
			setAllowTools('');
		} else {
			setMode('custom');
			setAllowTools(tools.join(', '));
		}
	}, [project?.permissionPolicy?.alwaysAllowTools, project]);

	const handleSave = async () => {
		if (!project) return;
		const parsedTools = allowTools
			.split(/[\n,]/)
			.map((tool) => tool.trim())
			.filter(Boolean);
		const permissionPolicy =
			mode === 'allow-all'
				? { alwaysAllowTools: ['*'] }
				: mode === 'ask'
					? { alwaysAllowTools: [] }
					: { alwaysAllowTools: parsedTools };
		try {
			await doUpdate({ projectId: project.projectId, permissionPolicy });
			toast.success('Tool policy updated');
			onUpdated();
		} catch (err) {
			toast.error('Failed to update policy', err instanceof Error ? err.message : undefined);
		}
	};

	return (
		<div className="rounded-lg border border-border bg-card p-4 space-y-4">
			<div className="flex items-center gap-2 text-muted-foreground">
				<Shield className="w-4 h-4 text-primary" />
				<span className="text-xs uppercase tracking-wider">Tool Policy</span>
			</div>
			{!project ? (
				<div className="text-xs text-muted-foreground">Loading project config...</div>
			) : (
				<>
					<div className="grid grid-cols-1 md:grid-cols-3 gap-2">
						{(['allow-all', 'ask', 'custom'] as const).map((value) => (
							<button
								key={value}
								type="button"
								onClick={() => setMode(value)}
								className={cn(
									'px-3 py-2 rounded-md border text-xs uppercase tracking-wider',
									mode === value
										? 'border-primary bg-primary/10 text-primary'
										: 'border-border text-muted-foreground',
								)}
							>
								{value === 'allow-all' ? 'Allow All' : value === 'ask' ? 'Ask' : 'Custom'}
							</button>
						))}
					</div>
					{mode === 'custom' && (
						<textarea
							value={allowTools}
							onChange={(e) => setAllowTools(e.target.value)}
							rows={3}
							className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					)}
					<div className="flex justify-end">
						<Button size="sm" onClick={handleSave} disabled={isPending}>
							{isPending ? (
								<Loader2 className="w-4 h-4 animate-spin" />
							) : (
								<Save className="w-4 h-4" />
							)}
							Save Policy
						</Button>
					</div>
				</>
			)}
		</div>
	);
}

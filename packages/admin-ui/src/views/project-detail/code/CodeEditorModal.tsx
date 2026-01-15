import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';
import type { ProjectCode } from '@/types/api';
import { Loader2, Save, X } from 'lucide-react';
import { useState } from 'react';

interface CodeEditorState {
	mode: 'create' | 'edit';
	kind: ProjectCode['kind'];
	entry?: ProjectCode;
}

type CreatePayload = ReturnType<typeof buildCreatePayload>;
type UpdatePayload = ReturnType<typeof buildUpdatePayload>;

interface CodeEditorModalProps {
	projectId: string;
	state: CodeEditorState;
	onClose: () => void;
	onCreate: (payload: CreatePayload) => void;
	onUpdate: (codeId: string, payload: UpdatePayload) => void;
	isSubmitting: boolean;
}

export function CodeEditorModal({
	projectId,
	state,
	onClose,
	onCreate,
	onUpdate,
	isSubmitting,
}: CodeEditorModalProps) {
	const toast = useToast();
	const initial = state.entry;
	const [name, setName] = useState(initial?.name ?? '');
	const [description, setDescription] = useState(
		initial && (initial.kind === 'skill' || initial.kind === 'tool') ? initial.description : '',
	);
	const [events, setEvents] = useState(initial?.kind === 'hook' ? initial.events.join(', ') : '');
	const [schemaText, setSchemaText] = useState(
		initial?.kind === 'tool' ? JSON.stringify(initial.schema, null, 2) : '{\n  "type": "object"\n}',
	);
	const [content, setContent] = useState(
		initial
			? initial.kind === 'skill'
				? initial.markdown
				: initial.typescript
			: state.kind === 'skill'
				? `---\nname: ${name || 'new-skill'}\ndescription: ${description || 'Skill description'}\n---\n\n# ${name || 'New Skill'}\n`
				: 'export default function() {\n\t// TODO\n}\n',
	);
	const [priority, setPriority] = useState(initial?.priority ?? 0);
	const [enabled, setEnabled] = useState(initial?.enabled ?? true);
	const [catalogId, setCatalogId] = useState(
		initial?.kind === 'skill'
			? (initial.skillId ?? '')
			: initial?.kind === 'hook'
				? (initial.hookId ?? '')
				: initial?.kind === 'tool'
					? (initial.toolId ?? '')
					: '',
	);

	const handleSubmit = () => {
		if (!name.trim()) {
			toast.error('Name is required.');
			return;
		}

		if (state.kind === 'tool') {
			try {
				JSON.parse(schemaText);
			} catch {
				toast.error('Tool schema must be valid JSON.');
				return;
			}
		}

		if (state.mode === 'create') {
			const payload = buildCreatePayload({
				kind: state.kind,
				name,
				description,
				events,
				schemaText,
				content,
				priority,
				enabled,
				catalogId,
				actor: 'admin-ui',
			});
			onCreate(payload);
			return;
		}

		if (!initial) return;
		const payload = buildUpdatePayload({
			kind: state.kind,
			name,
			description,
			events,
			schemaText,
			content,
			priority,
			enabled,
			catalogId,
			actor: 'admin-ui',
		});
		onUpdate(initial.codeId, payload);
	};

	const label = state.mode === 'create' ? 'Create' : 'Edit';

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
				<div className="p-6 border-b border-border flex items-center justify-between">
					<div>
						<h2 className="text-lg font-semibold">
							{label} {state.kind}
						</h2>
						<p className="text-xs text-muted-foreground mt-1">
							{projectId} - {state.kind === 'skill' ? 'SKILL.md' : 'TypeScript module'}
						</p>
					</div>
					<Button variant="ghost" size="icon" onClick={onClose}>
						<X className="w-4 h-4" />
					</Button>
				</div>

				<div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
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
							<label className="block text-sm font-medium mb-2">Priority</label>
							<input
								type="number"
								value={priority}
								onChange={(e) => setPriority(Number(e.target.value))}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
						</div>
					</div>

					{(state.kind === 'skill' || state.kind === 'tool') && (
						<div>
							<label className="block text-sm font-medium mb-2">Description</label>
							<input
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
							/>
						</div>
					)}

					{state.kind === 'hook' && (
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

					{state.kind === 'tool' && (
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
							{state.kind === 'skill' ? 'SKILL.md' : 'TypeScript'}
						</label>
						<textarea
							value={content}
							onChange={(e) => setContent(e.target.value)}
							rows={10}
							className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
						/>
					</div>

					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div>
							<label className="block text-sm font-medium mb-2">Catalog ID (optional)</label>
							<input
								value={catalogId}
								onChange={(e) => setCatalogId(e.target.value)}
								placeholder="catalog-id"
								className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
							/>
							<p className="text-xs text-muted-foreground mt-1">
								Set to promote an inline entry into the catalog.
							</p>
						</div>
						<div className="flex items-center gap-3 pt-7">
							<label className="inline-flex items-center gap-2 text-sm">
								<input
									type="checkbox"
									checked={enabled}
									onChange={(e) => setEnabled(e.target.checked)}
								/>
								Enabled
							</label>
						</div>
					</div>
				</div>

				<div className="p-6 border-t border-border flex justify-end gap-3">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button onClick={handleSubmit} disabled={isSubmitting}>
						{isSubmitting ? (
							<Loader2 className="w-4 h-4 animate-spin" />
						) : (
							<Save className="w-4 h-4" />
						)}
						{state.mode === 'create' ? 'Create' : 'Save'}
					</Button>
				</div>
			</div>
		</div>
	);
}

function buildCreatePayload(input: {
	kind: ProjectCode['kind'];
	name: string;
	description: string;
	events: string;
	schemaText: string;
	content: string;
	priority: number;
	enabled: boolean;
	catalogId: string;
	actor: string;
}) {
	const base = {
		name: input.name.trim(),
		enabled: input.enabled,
		priority: input.priority,
		actor: input.actor,
	};
	if (input.kind === 'skill') {
		return {
			kind: 'skill' as const,
			...base,
			description: input.description.trim() || 'Skill',
			markdown: input.content,
			...(input.catalogId ? { skillId: input.catalogId } : {}),
		};
	}
	if (input.kind === 'hook') {
		return {
			kind: 'hook' as const,
			...base,
			events: input.events
				.split(/[,\n]/)
				.map((v) => v.trim())
				.filter(Boolean),
			typescript: input.content,
			...(input.catalogId ? { hookId: input.catalogId } : {}),
		};
	}
	return {
		kind: 'tool' as const,
		...base,
		description: input.description.trim() || 'Tool',
		schema: JSON.parse(input.schemaText || '{}'),
		typescript: input.content,
		...(input.catalogId ? { toolId: input.catalogId } : {}),
	};
}

function buildUpdatePayload(input: {
	kind: ProjectCode['kind'];
	name: string;
	description: string;
	events: string;
	schemaText: string;
	content: string;
	priority: number;
	enabled: boolean;
	catalogId: string;
	actor: string;
}) {
	const base = {
		name: input.name.trim(),
		enabled: input.enabled,
		priority: input.priority,
		actor: input.actor,
	};
	if (input.kind === 'skill') {
		return {
			...base,
			description: input.description.trim() || 'Skill',
			markdown: input.content,
			...(input.catalogId ? { skillId: input.catalogId } : {}),
		};
	}
	if (input.kind === 'hook') {
		return {
			...base,
			events: input.events
				.split(/[,\n]/)
				.map((v) => v.trim())
				.filter(Boolean),
			typescript: input.content,
			...(input.catalogId ? { hookId: input.catalogId } : {}),
		};
	}
	return {
		...base,
		description: input.description.trim() || 'Tool',
		schema: JSON.parse(input.schemaText || '{}'),
		typescript: input.content,
		...(input.catalogId ? { toolId: input.catalogId } : {}),
	};
}

export type { CodeEditorState };
export { buildCreatePayload, buildUpdatePayload };

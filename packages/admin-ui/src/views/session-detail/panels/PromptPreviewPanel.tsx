import { Button } from '@/components/ui/button';
import { useApiMutation } from '@/hooks';
import { ApiError, previewSessionPrompt } from '@/lib/api-client';
import type { PromptContext } from '@/types/api';
import { FileText, Loader2, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { shortHash } from '../utils';

interface PromptPreviewPanelProps {
	sessionId: string;
}

export function PromptPreviewPanel({ sessionId }: PromptPreviewPanelProps) {
	const [userPrompt, setUserPrompt] = useState('');
	const [preview, setPreview] = useState<PromptContext | null>(null);
	const [error, setError] = useState<string | null>(null);
	const { mutate: doPreview, isPending } = useApiMutation((payload: { userPrompt?: string }) =>
		previewSessionPrompt(sessionId, payload),
	);

	const handlePreview = async () => {
		try {
			setError(null);
			const result = await doPreview({ userPrompt: userPrompt || undefined });
			if (result) {
				setPreview(result);
			}
		} catch (err) {
			if (err instanceof ApiError && err.isNotFound) {
				setError('Prompt preview not available for this backend.');
			} else {
				setError(err instanceof Error ? err.message : 'Failed to preview prompt');
			}
		}
	};

	return (
		<div className="rounded-lg border border-border bg-card p-4 space-y-4">
			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2 text-muted-foreground">
					<FileText className="w-4 h-4 text-primary" />
					<span className="text-xs uppercase tracking-wider">Prompt Preview</span>
				</div>
				<Button size="sm" onClick={handlePreview} disabled={isPending}>
					{isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
					Preview
				</Button>
			</div>

			<textarea
				value={userPrompt}
				onChange={(e) => setUserPrompt(e.target.value)}
				placeholder="Optional user prompt to include in preview..."
				rows={3}
				className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
			/>

			{error && (
				<div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
					{error}
				</div>
			)}

			{preview && (
				<div className="space-y-3">
					<div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
						<div className="rounded-md border border-border bg-muted/30 p-3">
							<div className="text-muted-foreground uppercase tracking-wider">Tokens</div>
							<div className="font-mono text-sm">{preview.tokenEstimate}</div>
						</div>
						<div className="rounded-md border border-border bg-muted/30 p-3">
							<div className="text-muted-foreground uppercase tracking-wider">Model</div>
							<div className="font-mono text-sm">{preview.model.id}</div>
						</div>
						<div className="rounded-md border border-border bg-muted/30 p-3">
							<div className="text-muted-foreground uppercase tracking-wider">Provider</div>
							<div className="font-mono text-sm">{preview.model.provider}</div>
						</div>
						<div className="rounded-md border border-border bg-muted/30 p-3">
							<div className="text-muted-foreground uppercase tracking-wider">Thinking</div>
							<div className="font-mono text-sm">{preview.model.thinkingLevel}</div>
						</div>
					</div>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Composed Prompt
						</summary>
						<pre className="mt-3 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-72 overflow-auto">
							{preview.composedPrompt}
						</pre>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Base Prompt
						</summary>
						<pre className="mt-3 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-64 overflow-auto">
							{preview.basePrompt}
						</pre>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Request Messages
						</summary>
						<div className="mt-3 space-y-3">
							{preview.requestMessages.map((message, idx) => (
								<div
									key={`${message.role}-${idx}`}
									className="rounded-md border border-border bg-background/50 p-3"
								>
									<div className="text-[10px] uppercase tracking-wider text-muted-foreground">
										{message.role}
									</div>
									<pre className="mt-2 text-xs whitespace-pre-wrap">{message.content}</pre>
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Context Files ({preview.contextFiles.length})
						</summary>
						<div className="mt-3 space-y-2">
							{preview.contextFiles.map((file) => (
								<details
									key={file.path}
									className="rounded-md border border-border bg-background/40 p-2"
								>
									<summary className="cursor-pointer text-xs font-mono">
										{file.path} <span className="text-muted-foreground">({file.source})</span>
									</summary>
									<pre className="mt-2 text-xs whitespace-pre-wrap">{file.content}</pre>
								</details>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Skills ({preview.skills.length})
						</summary>
						<div className="mt-3 space-y-2 text-xs">
							{preview.skills.map((skill) => (
								<div key={`${skill.name}-${skill.path}`}>
									<span className="font-mono">{skill.name}</span> - {skill.description}
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Tools ({preview.tools.length})
						</summary>
						<div className="mt-3 space-y-2 text-xs">
							{preview.tools.map((tool) => (
								<div key={tool.name}>
									<span className="font-mono">{tool.name}</span> - {tool.description}
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Hooks ({preview.hooks.length})
						</summary>
						<div className="mt-3 space-y-2 text-xs">
							{preview.hooks.map((hook) => (
								<div key={hook.path}>
									<span className="font-mono">{hook.path}</span> - {hook.events.join(', ')}
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Space Code
						</summary>
						<div className="mt-3 space-y-2 text-xs">
							<div className="text-muted-foreground uppercase tracking-wider">Skills</div>
							{preview.projectCode.skills.map((skill) => (
								<div key={skill.codeId}>
									<span className="font-mono">{skill.name}</span> - {shortHash(skill.contentHash)}
								</div>
							))}
							<div className="text-muted-foreground uppercase tracking-wider mt-2">Hooks</div>
							{preview.projectCode.hooks.map((hook) => (
								<div key={hook.codeId}>
									<span className="font-mono">{hook.name}</span> - {shortHash(hook.contentHash)}
								</div>
							))}
							<div className="text-muted-foreground uppercase tracking-wider mt-2">Tools</div>
							{preview.projectCode.tools.map((tool) => (
								<div key={tool.codeId}>
									<span className="font-mono">{tool.name}</span> - {shortHash(tool.contentHash)}
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Injections
						</summary>
						<div className="mt-3 space-y-2 text-xs">
							<div className="text-muted-foreground uppercase tracking-wider">Skills</div>
							{preview.injections.skills.map((skill) => (
								<div key={skill.injectionId}>
									<span className="font-mono">{skill.name}</span> - {shortHash(skill.contentHash)}
								</div>
							))}
							<div className="text-muted-foreground uppercase tracking-wider mt-2">Hooks</div>
							{preview.injections.hooks.map((hook) => (
								<div key={hook.injectionId}>
									<span className="font-mono">{hook.name}</span> - {shortHash(hook.contentHash)}
								</div>
							))}
							<div className="text-muted-foreground uppercase tracking-wider mt-2">Tools</div>
							{preview.injections.tools.map((tool) => (
								<div key={tool.injectionId}>
									<span className="font-mono">{tool.name}</span> - {shortHash(tool.contentHash)}
								</div>
							))}
						</div>
					</details>

					<details className="rounded-md border border-border bg-muted/20 p-3">
						<summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
							Static Overrides
						</summary>
						<div className="mt-3 space-y-2 text-xs text-muted-foreground">
							<div>Mode: {preview.staticOverrides.mode}</div>
							{preview.staticOverrides.systemPrompt && (
								<pre className="mt-2 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-40 overflow-auto">
									{preview.staticOverrides.systemPrompt}
								</pre>
							)}
							{preview.staticOverrides.appendPrompt && (
								<pre className="mt-2 text-xs whitespace-pre-wrap bg-background/50 rounded p-3 max-h-40 overflow-auto">
									{preview.staticOverrides.appendPrompt}
								</pre>
							)}
						</div>
					</details>
				</div>
			)}
		</div>
	);
}

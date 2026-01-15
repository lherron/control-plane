import { useApiQuery } from '@/hooks';
import { ApiError, getPromptHistory } from '@/lib/api-client';
import { Clock } from 'lucide-react';

interface PromptHistoryPanelProps {
	sessionId: string;
}

export function PromptHistoryPanel({ sessionId }: PromptHistoryPanelProps) {
	const {
		data: history,
		isLoading,
		error,
	} = useApiQuery(['session-prompt-history', sessionId], () => getPromptHistory(sessionId), {
		enabled: !!sessionId,
	});

	const showError =
		error instanceof ApiError && error.isNotFound
			? 'Prompt history not available.'
			: error?.message;

	return (
		<div className="rounded-lg border border-border bg-card p-4 space-y-4">
			<div className="flex items-center gap-2 text-muted-foreground">
				<Clock className="w-4 h-4 text-primary" />
				<span className="text-xs uppercase tracking-wider">Prompt History</span>
			</div>

			{showError && (
				<div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
					{showError}
				</div>
			)}

			{!showError && (isLoading || !history) && (
				<div className="text-xs text-muted-foreground">Loading prompt history...</div>
			)}

			{!showError && history && history.length === 0 && (
				<div className="text-xs text-muted-foreground">No prompt history recorded.</div>
			)}

			{!showError && history && history.length > 0 && (
				<div className="space-y-2">
					{history.map((entry) => (
						<details key={entry.runId} className="rounded-md border border-border bg-muted/20 p-3">
							<summary className="cursor-pointer text-xs flex items-center justify-between">
								<span className="font-mono">{entry.runId}</span>
								<span className="text-muted-foreground">
									{new Date(entry.createdAt).toLocaleString()}
								</span>
							</summary>
							<pre className="mt-3 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-64 overflow-auto">
								{entry.composedPrompt}
							</pre>
							{entry.userPrompt && (
								<pre className="mt-3 text-xs whitespace-pre-wrap bg-background/40 rounded p-3 max-h-40 overflow-auto">
									{entry.userPrompt}
								</pre>
							)}
						</details>
					))}
				</div>
			)}
		</div>
	);
}

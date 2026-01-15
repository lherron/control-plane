import type { ProjectConfig } from '@/types/api';
import { InjectionsPanel } from './panels/InjectionsPanel';
import { PromptHistoryPanel } from './panels/PromptHistoryPanel';
import { PromptPatchesPanel } from './panels/PromptPatchesPanel';
import { PromptPreviewPanel } from './panels/PromptPreviewPanel';
import { ToolPolicyPanel } from './panels/ToolPolicyPanel';

interface SessionControlTabProps {
	sessionId: string;
	projectConfig?: ProjectConfig | null;
	onProjectUpdated: () => void;
}

export function SessionControlTab({
	sessionId,
	projectConfig,
	onProjectUpdated,
}: SessionControlTabProps) {
	return (
		<div className="space-y-6">
			<PromptPreviewPanel sessionId={sessionId} />
			<InjectionsPanel sessionId={sessionId} />
			<PromptPatchesPanel sessionId={sessionId} />
			<ToolPolicyPanel project={projectConfig} onUpdated={onProjectUpdated} />
			<PromptHistoryPanel sessionId={sessionId} />
		</div>
	);
}

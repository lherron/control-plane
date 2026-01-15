import type { ProjectId } from '@lherron/shared';
import { Type } from '@sinclair/typebox';

/**
 * Project information returned by the callback.
 */
export interface ProjectInfo {
	projectId: ProjectId;
	name?: string;
	rootDir?: string;
	description?: string;
	backend?: string;
	sidecarEnabled?: boolean;
	bindings?: Array<{
		gatewayId: string;
		channelId?: string;
	}>;
}

/**
 * Callback to get project info.
 */
export type GetProjectInfoCallback = () => Promise<ProjectInfo>;

/**
 * Format ProjectInfo into a readable string for Master.
 */
function formatProjectInfo(info: ProjectInfo): string {
	const lines: string[] = [];

	lines.push(`Project: ${info.name ?? info.projectId}`);
	if (info.description) {
		lines.push(`Description: ${info.description}`);
	}
	if (info.rootDir) {
		lines.push(`Root directory: ${info.rootDir}`);
	}
	if (info.backend) {
		lines.push(`Backend: ${info.backend}`);
	}
	lines.push(`Sidecar: ${info.sidecarEnabled ? 'enabled' : 'disabled'}`);

	if (info.bindings && info.bindings.length > 0) {
		lines.push('');
		lines.push('Bindings:');
		for (const binding of info.bindings) {
			lines.push(
				`  - ${binding.gatewayId}${binding.channelId ? ` (channel: ${binding.channelId})` : ''}`,
			);
		}
	}

	return lines.join('\n');
}

/**
 * Creates the get_project_info tool for Master.
 *
 * This tool allows Master to answer questions about the current project/space.
 */
export function createProjectInfoTool(getInfo: GetProjectInfoCallback) {
	const schema = Type.Object({});

	return {
		name: 'get_project_info',
		label: 'Get Project Info',
		description: `Get information about the current project/space.

Use this tool when:
- User asks "what project is this?"
- User asks "what space am I in?"
- User asks about the project configuration`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			_params: Record<string, never>,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const info = await getInfo();
			const formatted = formatProjectInfo(info);

			return {
				content: [
					{
						type: 'text' as const,
						text: formatted,
					},
				],
				details: {
					projectId: info.projectId,
					name: info.name,
					hasBindings: (info.bindings?.length ?? 0) > 0,
				},
			};
		},
	};
}

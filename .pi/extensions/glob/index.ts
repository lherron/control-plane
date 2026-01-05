import { Type } from '@sinclair/typebox';
import type { ExtensionAPI } from '@mariozechner/pi-coding-agent';
import { Text } from '@mariozechner/pi-tui';
import { globSync } from 'glob';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const MAX_RESULTS = 500;

interface GlobDetails {
	pattern: string;
	searchPath: string;
	files: string[];
	totalMatches: number;
	truncated: boolean;
}

export default function registerGlob(pi: ExtensionAPI): void {
	pi.registerTool({
		name: 'glob',
		label: 'Glob',
		description: `Fast file pattern matching tool that works with any codebase size. Supports glob patterns like "**/*.js" or "src/**/*.ts". Returns matching file paths sorted by modification time. Use this tool when you need to find files by name patterns. When you are doing an open ended search that may require multiple rounds of globbing and grepping, use the Agent tool instead. You can call multiple tools in a single response. It is always better to speculatively perform multiple searches in parallel if they are potentially useful.`,

		parameters: Type.Object({
			pattern: Type.String({ description: 'The glob pattern to match files against' }),
			path: Type.Optional(
				Type.String({
					description:
						'The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.',
				})
			),
		}),

		async execute(_toolCallId, args, _onUpdate, ctx) {
			const params = args as { pattern: string; path?: string };

			// Resolve search path
			const searchPath = params.path
				? isAbsolute(params.path)
					? params.path
					: resolve(ctx.cwd, params.path)
				: ctx.cwd;

			// Run glob
			const matches = globSync(params.pattern, {
				cwd: searchPath,
				dot: true,
				nodir: true,
				ignore: ['**/node_modules/**', '**/.git/**'],
			});

			// Get mtime for each file and sort by modification time (newest first)
			const filesWithMtime: { path: string; mtime: number }[] = [];
			for (const match of matches) {
				const fullPath = resolve(searchPath, match);
				try {
					const stats = statSync(fullPath);
					filesWithMtime.push({ path: match, mtime: stats.mtimeMs });
				} catch {
					// Skip files that can't be stated (permissions, deleted, etc.)
					filesWithMtime.push({ path: match, mtime: 0 });
				}
			}

			filesWithMtime.sort((a, b) => b.mtime - a.mtime);

			// Truncate if needed
			const totalMatches = filesWithMtime.length;
			const truncated = totalMatches > MAX_RESULTS;
			const files = filesWithMtime.slice(0, MAX_RESULTS).map((f) => f.path);

			// Format result text
			let text: string;
			if (files.length === 0) {
				text = `No files matching "${params.pattern}"`;
			} else {
				const header = truncated
					? `Found ${totalMatches} files (showing first ${MAX_RESULTS}):\n`
					: `Found ${files.length} file${files.length === 1 ? '' : 's'}:\n`;
				text = header + files.join('\n');
			}

			return {
				content: [{ type: 'text', text }],
				details: {
					pattern: params.pattern,
					searchPath,
					files,
					totalMatches,
					truncated,
				} as GlobDetails,
			};
		},

		renderCall(args, theme) {
			const params = args as { pattern?: string; path?: string };
			let text = theme.fg('toolTitle', theme.bold('glob '));
			text += theme.fg('accent', params.pattern ?? '...');
			if (params.path) {
				text += theme.fg('muted', ` in ${params.path}`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme) {
			const details = result.details as GlobDetails | undefined;
			if (!details) {
				return new Text(theme.fg('muted', 'No results'), 0, 0);
			}

			const { files, totalMatches, truncated } = details;

			if (files.length === 0) {
				return new Text(theme.fg('warning', 'No matches'), 0, 0);
			}

			// Compact view: just count
			let text = theme.fg('success', `${totalMatches} file${totalMatches === 1 ? '' : 's'}`);
			if (truncated) {
				text += theme.fg('warning', ` (showing ${MAX_RESULTS})`);
			}

			// Expanded view: show file list
			if (expanded) {
				const displayFiles = files.slice(0, 50); // Limit display in TUI
				for (const file of displayFiles) {
					text += '\n' + theme.fg('dim', `  ${file}`);
				}
				if (files.length > 50) {
					text += '\n' + theme.fg('muted', `  ... and ${files.length - 50} more`);
				}
			}

			return new Text(text, 0, 0);
		},
	});
}

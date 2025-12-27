/**
 * Core types for the agent-spaces package
 */

// ============================================================================
// Catalog References
// ============================================================================

/**
 * A reference to an item in the catalog
 * Format: "skill:code-review", "hook:pre-commit", "tool:generate-image", "command:commit"
 */
export interface CatalogRef {
	catalog: string;
}

/**
 * Parse a catalog reference string into its type and id
 */
export function parseCatalogRef(ref: string): { type: CatalogItemType; id: string } {
	const [type, ...rest] = ref.split(':');
	const id = rest.join(':');
	if (!type || !id) {
		throw new Error(`Invalid catalog ref: ${ref}`);
	}
	if (!['skill', 'hook', 'tool', 'command'].includes(type)) {
		throw new Error(`Invalid catalog ref type: ${type}`);
	}
	return { type: type as CatalogItemType, id };
}

export type CatalogItemType = 'skill' | 'hook' | 'tool' | 'command';

// ============================================================================
// Skill Types
// ============================================================================

export interface SkillFrontmatter {
	name?: string;
	description?: string;
	license?: string;
	compatibility?: string;
	metadata?: Record<string, string>;
	allowedTools?: string[];
}

export interface SkillResource {
	path: string;
	contentHash: string;
	sizeBytes: number;
	mimeType?: string;
	lastUpdatedAt: number;
}

export interface SkillMeta {
	skillId: string;
	name: string;
	description?: string;
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export interface SpaceSkillCode {
	kind: 'skill';
	codeId: string;
	name: string;
	description: string;
	markdown: string;
	skillId?: string;
	frontmatter?: SkillFrontmatter;
	resources?: SkillResource[];
	contentHash: string;
	enabled: boolean;
	priority: number;
	createdAt: number;
	createdBy: string;
	updatedAt: number;
	updatedBy: string;
}

// ============================================================================
// Hook Types
// ============================================================================

export type HookEvent =
	| 'PreToolUse'
	| 'PostToolUse'
	| 'PreUserMessage'
	| 'PostUserMessage'
	| 'Notification'
	| 'Stop';

export interface HookMeta {
	hookId: string;
	name: string;
	events: string[];
	description?: string;
	timeout?: number;
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export interface SpaceHookCode {
	kind: 'hook';
	codeId: string;
	name: string;
	events: string[];
	typescript: string;
	hookId?: string;
	contentHash: string;
	enabled: boolean;
	priority: number;
	createdAt: number;
	createdBy: string;
	updatedAt: number;
	updatedBy: string;
}

// ============================================================================
// Tool Types
// ============================================================================

export interface JSONSchema {
	type?: string;
	properties?: Record<string, JSONSchema>;
	required?: string[];
	items?: JSONSchema;
	enum?: unknown[];
	description?: string;
	default?: unknown;
	[key: string]: unknown;
}

export interface ToolMeta {
	toolId: string;
	name: string;
	description: string;
	schema: JSONSchema;
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export interface SpaceToolCode {
	kind: 'tool';
	codeId: string;
	name: string;
	description: string;
	schema: JSONSchema;
	typescript: string;
	toolId?: string;
	contentHash: string;
	enabled: boolean;
	priority: number;
	createdAt: number;
	createdBy: string;
	updatedAt: number;
	updatedBy: string;
}

// ============================================================================
// Command Types
// ============================================================================

export interface CommandFrontmatter {
	name: string;
	description: string;
	allowedTools?: string[];
	agents?: string[];
}

export interface CommandMeta {
	commandId: string;
	name: string;
	description: string;
	allowedTools?: string[];
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export interface SpaceCommandCode {
	kind: 'command';
	codeId: string;
	name: string;
	description: string;
	markdown: string;
	commandId?: string;
	allowedTools?: string[];
	contentHash: string;
	enabled: boolean;
	priority: number;
	createdAt: number;
	createdBy: string;
	updatedAt: number;
	updatedBy: string;
}

// ============================================================================
// Space Types
// ============================================================================

export type SpaceCode = SpaceSkillCode | SpaceHookCode | SpaceToolCode | SpaceCommandCode;

export interface LocalSkillEntry {
	name: string;
	path: string;
	description?: string;
}

export interface LocalHookEntry {
	name: string;
	path: string;
	events: string[];
}

export interface LocalToolEntry {
	name: string;
	path: string;
	description?: string;
}

export interface LocalCommandEntry {
	name: string;
	path: string;
	description?: string;
}

export interface SpaceJson {
	version: 1;
	name: string;
	description?: string;
	refs: CatalogRef[];
	local: {
		skills: LocalSkillEntry[];
		hooks: LocalHookEntry[];
		tools: LocalToolEntry[];
		commands: LocalCommandEntry[];
	};
}

export interface ResolvedSpace {
	name: string;
	skills: SpaceSkillCode[];
	hooks: SpaceHookCode[];
	tools: SpaceToolCode[];
	commands: SpaceCommandCode[];
}

// ============================================================================
// Merge Types
// ============================================================================

export interface MergeConflict {
	kind: 'skill' | 'hook' | 'tool' | 'command';
	name: string;
	sources: string[];
	winner: string;
}

export interface MergeSummary {
	totalSkills: number;
	totalHooks: number;
	totalTools: number;
	totalCommands: number;
	conflictCount: number;
}

export interface ResolvedMerge {
	skills: Array<{ source: string; item: SpaceSkillCode }>;
	hooks: Array<{ source: string; item: SpaceHookCode }>;
	tools: Array<{ source: string; item: SpaceToolCode }>;
	commands: Array<{ source: string; item: SpaceCommandCode }>;
	conflicts: MergeConflict[];
	summary: MergeSummary;
}

// ============================================================================
// Build/Materialize Types
// ============================================================================

export interface BuildOptions {
	outputDir?: string;
}

export interface BuildManifest {
	spaceDir: string;
	outputDir: string;
	builtAt: number;
	skills: { name: string; path: string }[];
	hooks: { name: string; sourcePath: string; compiledPath: string }[];
	tools: { name: string; sourcePath: string }[];
	commands: { name: string; path: string }[];
}

export interface MaterializeOptions {
	outputDir: string;
	format: 'plugin' | 'standalone';
	clean?: boolean;
}

export interface MaterializeManifest {
	spaces: string[];
	outputDir: string;
	materializedAt: number;
	pluginJson?: string;
	hooksJson?: string;
	skills: { name: string; outputPath: string }[];
	hooks: { name: string; outputPath: string; compiledPath: string }[];
	tools: { name: string; outputPath: string }[];
	commands: { name: string; outputPath: string }[];
	conflicts: MergeConflict[];
}

export interface DematerializeOptions {
	inputDir: string;
	deleteMissing?: boolean;
	actor?: string;
}

export interface DematerializeResult {
	skills: { name: string; action: 'added' | 'updated' | 'removed' }[];
	hooks: { name: string; action: 'added' | 'updated' | 'removed' }[];
	tools: { name: string; action: 'added' | 'updated' | 'removed' }[];
	commands: { name: string; action: 'added' | 'updated' | 'removed' }[];
}

// ============================================================================
// Plugin Types (Claude Code compatible)
// ============================================================================

export interface PluginManifest {
	name: string;
	version: string;
	description: string;
	skills?: string;
	commands?: string;
	hooks?: string;
}

export interface HooksConfig {
	hooks: {
		[event: string]: Array<{
			matcher: string;
			hooks: Array<{
				type: 'command';
				command: string;
				timeout?: number;
			}>;
		}>;
	};
}

// ============================================================================
// Archive Types
// ============================================================================

export interface ArchiveMeta {
	version: string;
	createdAt: string;
	createdBy?: string;
	checksum: string;
}

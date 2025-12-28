export type CatalogItemType = 'skill' | 'hook' | 'tool' | 'command';
export type CatalogGroup = 'skills' | 'hooks' | 'tools' | 'commands';

export interface SpacesApiConfig {
	catalogDir: string;
	spacesDir: string;
	tempDir: string;
	claudePath?: string;
	configPath?: string;
	allowedOrigins?: string[];
}

export interface CatalogRef {
	catalog: string;
}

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

export interface SpaceWarning {
	kind: 'missing_ref' | 'missing_local' | 'invalid_space' | 'conflict' | 'integrity';
	message: string;
	ref?: string;
	path?: string;
	name?: string;
}

export interface CountByType {
	skills: number;
	hooks: number;
	tools: number;
	commands: number;
	total: number;
}

export interface SpaceSummary {
	name: string;
	path: string;
	description?: string;
	refsCount: CountByType;
	localCount: CountByType;
	lastBuiltAt?: number;
	warnings: SpaceWarning[];
}

export interface SpaceDetail {
	name: string;
	path: string;
	description?: string;
	spaceJson: SpaceJson;
	refs: CatalogRef[];
	local: SpaceJson['local'];
	warnings: SpaceWarning[];
}

export interface SkillResource {
	path: string;
	contentHash: string;
	sizeBytes: number;
	lastUpdatedAt: number;
	mimeType?: string;
}

export interface CatalogItemSummary {
	id: string;
	type: CatalogItemType;
	name?: string;
	description?: string;
	updatedAt?: number;
	contentHash?: string;
	usageCount?: number;
}

export interface CatalogItemDetail {
	id: string;
	type: CatalogItemType;
	name?: string;
	description?: string;
	markdown?: string;
	typescript?: string;
	schema?: Record<string, unknown>;
	events?: string[];
	allowedTools?: string[];
	contentHash?: string;
	updatedAt?: number;
	resources?: SkillResource[];
}

export interface FileReadResponse {
	path: string;
	content: string;
	encoding: 'utf8';
	sizeBytes: number;
	mtimeMs: number;
	etag: string;
}

export interface ResolvedSkillItem {
	kind: 'skill';
	name: string;
	description?: string;
	markdown: string;
	contentHash?: string;
	sourceId?: string;
}

export interface ResolvedHookItem {
	kind: 'hook';
	name: string;
	events: string[];
	typescript: string;
	contentHash?: string;
	sourceId?: string;
}

export interface ResolvedToolItem {
	kind: 'tool';
	name: string;
	description?: string;
	schema?: Record<string, unknown>;
	typescript: string;
	contentHash?: string;
	sourceId?: string;
}

export interface ResolvedCommandItem {
	kind: 'command';
	name: string;
	description?: string;
	allowedTools?: string[];
	markdown: string;
	contentHash?: string;
	sourceId?: string;
}

export type ResolvedItem =
	| ResolvedSkillItem
	| ResolvedHookItem
	| ResolvedToolItem
	| ResolvedCommandItem;

export interface ResolvedMergeItem<T extends ResolvedItem> {
	source: string;
	item: T;
}

export interface MergeConflict {
	kind: CatalogItemType;
	name: string;
	sources: string[];
	winner: string;
}

export interface ResolvedMerge {
	skills: ResolvedMergeItem<ResolvedSkillItem>[];
	hooks: ResolvedMergeItem<ResolvedHookItem>[];
	tools: ResolvedMergeItem<ResolvedToolItem>[];
	commands: ResolvedMergeItem<ResolvedCommandItem>[];
	conflicts: MergeConflict[];
	summary: {
		totalSkills: number;
		totalHooks: number;
		totalTools: number;
		totalCommands: number;
		conflictCount: number;
	};
}

export interface MaterializeManifest {
	spaces: string[];
	outputDir: string;
	materializedAt: number;
	pluginJson?: string;
	hooksJson?: string;
	skills: Array<{ name: string; outputPath: string }>;
	hooks: Array<{ name: string; outputPath: string; compiledPath?: string }>;
	tools: Array<{ name: string; outputPath: string }>;
	commands: Array<{ name: string; outputPath: string }>;
	conflicts: MergeConflict[];
}

export interface ArchiveMeta {
	version: string;
	createdAt: string;
	createdBy?: string;
	checksum?: string;
}

export interface ArchiveValidateResult {
	valid: boolean;
	meta?: ArchiveMeta;
	error?: string;
}

export interface ArchivePackResult {
	archivePath: string;
	meta?: ArchiveMeta;
}

export interface ArchiveUnpackResult {
	files: string[];
	meta: ArchiveMeta;
	outputDir: string;
}

export interface IntegrityIssue {
	kind: 'missing_ref' | 'missing_local' | 'duplicate' | 'invalid';
	message: string;
	ref?: string;
	path?: string;
	name?: string;
}

export interface IntegrityResult {
	space: string;
	issues: IntegrityIssue[];
	ok: boolean;
}

export interface JobStatus {
	id: string;
	status: 'queued' | 'running' | 'completed' | 'failed';
	startedAt?: number;
	completedAt?: number;
	error?: string;
	result?: unknown;
}

export interface JobEvent {
	id: string;
	timestamp: number;
	level: 'info' | 'warn' | 'error';
	message: string;
}

/**
 * @lherron/agent-spaces
 *
 * Core library for managing agent spaces - composable expertise modules
 * for Claude Code and other coding agents.
 */

// Types
export * from './types.js';
export * from './errors.js';

// Catalog stores
export {
	Catalog,
	SkillCatalogStore,
	HookCatalogStore,
	ToolCatalogStore,
	CommandCatalogStore,
	type CatalogOptions,
	type HookWriteInput,
	type ToolWriteInput,
	type CommandWriteInput,
} from './catalog/index.js';

// Space store
export { SpaceStore, type SpaceStoreOptions } from './space/index.js';

// Materializer
export {
	Materializer,
	generatePluginManifest,
	generateHooksConfig,
	mergeSpaces,
	type MaterializerOptions,
} from './materializer/index.js';

// Parsers
export {
	parseSkillFrontmatter,
	parseCommandFrontmatter,
	generateMarkdownWithFrontmatter,
	extractTitle,
	extractDescription,
	validateTypeScript,
	transpileTypeScript,
	extractJSDocMetadata,
	type ParsedMarkdown,
	type ValidationResult,
	type TranspileOptions,
	type TranspileResult,
	type JSDocMetadata,
} from './parser/index.js';

// Archive
export { packSpace, unpackSpace, validateArchive, type PackOptions, type UnpackResult } from './archive/index.js';

// Filesystem utilities
export {
	computeContentHash,
	ensureDir,
	atomicWrite,
	atomicWriteJson,
	readJson,
	readJsonOrNull,
	fileExists,
	dirExists,
	remove,
	copyFile,
	listFilesRecursive,
	listFilesRelative,
	listSubdirs,
	getStats,
} from './fs/index.js';

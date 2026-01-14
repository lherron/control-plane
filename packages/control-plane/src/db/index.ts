/**
 * SQLite database module exports.
 *
 * This module provides:
 * - SqliteState: database connection management
 * - Migrations: schema evolution
 * - Repositories: DB-backed data access
 * - Import: legacy data migration
 */

export { SqliteState, resolveStateDbPath, sqliteDbExists } from './sqlite-state.js';
export type { SqliteStateOptions, TransactionOptions } from './sqlite-state.js';

export { runMigrations, migrations } from './migrations/index.js';
export type { Migration } from './migrations/index.js';

export {
	ProjectRepositoryDb,
	SpaceRepositoryDb,
} from './repositories/index.js';
export {
	SessionRepositoryDb,
	type CreateSessionOptions,
	type UpdateSessionOptions,
	type SessionRepositoryCallbacks,
} from './repositories/index.js';

export {
	RunHistoryRepositoryDb,
	type RunHistoryOptions,
} from './repositories/index.js';

export { RecordingsRepositoryDb } from './repositories/index.js';

export { WrkqActorDirectoryDb, type WrkqActorRecord } from './repositories/index.js';
export { WrkqIndexServiceDb } from './repositories/index.js';

// Catalog stores
export { SkillCatalogStoreDb } from './repositories/index.js';
export { HookCatalogStoreDb } from './repositories/index.js';
export { ToolCatalogStoreDb } from './repositories/index.js';

// Phase 6: Preferences and Media
export { PreferenceStoreDb } from './repositories/index.js';
export { MediaRepositoryDb, MediaRepositoryFile } from './repositories/index.js';
export { SessionOutputsRepositoryDb, resolveStorageRoot } from './repositories/index.js';

export {
	importLegacyData,
	isImportCompleted,
	getImportCompletedAt,
	clearImportMarker,
	type ImportStats,
} from './import.js';

// CLI commands
export {
	handleDbCommand,
	printDbHelp,
	getDbStatus,
	runVerify,
	runExport,
	runCompact,
	type DbCommand,
	type CompactOptions,
	type CompactResult,
} from './db-cli.js';

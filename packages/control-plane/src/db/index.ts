/**
 * SQLite database module exports.
 *
 * This module provides:
 * - SqliteState: database connection management
 * - Migrations: schema evolution
 * - Repositories: DB-backed data access
 */

export { SqliteState, resolveStateDbPath, sqliteDbExists } from './sqlite-state.js';
export type { SqliteStateOptions, TransactionOptions } from './sqlite-state.js';

export { runMigrations, migrations } from './migrations/index.js';
export type { Migration } from './migrations/index.js';

export { ProjectRepositoryDb } from './repositories/index.js';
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
export { ProjectRosterRepositoryDb } from './repositories/index.js';
export { WorkItemRepositoryDb } from './repositories/index.js';
export { WorkItemRoleBindingsRepositoryDb } from './repositories/index.js';
export { WorkItemLocksRepositoryDb } from './repositories/index.js';
export { WorkItemEventsRepositoryDb } from './repositories/index.js';
export { RunOutputsRepositoryDb } from './repositories/index.js';
export { RunEventsRepositoryDb } from './repositories/index.js';
export { HarnessProcessRepositoryDb } from './repositories/index.js';
export { CronJobsRepositoryDb } from './repositories/index.js';
export { SystemEventsRepositoryDb } from './repositories/index.js';
export { HeartbeatConfigRepositoryDb } from './repositories/index.js';

// Ralph (agentic spec loop)
export {
	RalphConfigRepositoryDb,
	RalphRunsRepositoryDb,
	RalphIterationsRepositoryDb,
} from './repositories/index.js';

// Catalog stores
export { SkillCatalogStoreDb } from './repositories/index.js';
export { HookCatalogStoreDb } from './repositories/index.js';
export { ToolCatalogStoreDb } from './repositories/index.js';

// Phase 6: Preferences and Media
export { PreferenceStoreDb } from './repositories/index.js';
export { MediaRepositoryDb } from './repositories/index.js';
export { SessionOutputsRepositoryDb, resolveStorageRoot } from './repositories/index.js';

// Specs
export { SpecsRepositoryDb } from './repositories/index.js';

// CLI commands
export {
	handleDbCommand,
	printDbHelp,
	getDbStatus,
	type DbCommand,
} from './db-cli.js';

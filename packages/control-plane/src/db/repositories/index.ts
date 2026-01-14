/**
 * SQLite-backed repository implementations.
 *
 * These provide the same interfaces as the file-based implementations
 * but persist to SQLite instead.
 */

export { ProjectRepositoryDb, SpaceRepositoryDb } from './project-repository.js';
export { SessionRepositoryDb } from './session-repository.js';
export type {
	CreateSessionOptions,
	UpdateSessionOptions,
	SessionRepositoryCallbacks,
} from './session-repository.js';
export { RunHistoryRepositoryDb } from './run-repository.js';
export type { RunHistoryOptions } from './run-repository.js';
export { RecordingsRepositoryDb } from './recordings-repository.js';
export { WrkqActorDirectoryDb } from './wrkq-actor-directory.js';
export type { WrkqActorRecord } from './wrkq-actor-directory.js';
export { WrkqIndexServiceDb } from './wrkq-index-service.js';

// Catalog stores
export { SkillCatalogStoreDb } from './skill-catalog-store.js';
export { HookCatalogStoreDb } from './hook-catalog-store.js';
export { ToolCatalogStoreDb } from './tool-catalog-store.js';

// Phase 6: Preferences and Media
export { PreferenceStoreDb } from './preference-store.js';
export { MediaRepositoryDb, MediaRepositoryFile } from './media-repository.js';
export { SessionOutputsRepositoryDb, resolveStorageRoot } from './session-outputs-repository.js';

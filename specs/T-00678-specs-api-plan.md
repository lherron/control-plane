# Implementation Plan: Specs CRUD API (T-00678)

## Overview

Implement a CRUD API for spec documents in control-plane. Specs are structured documents with sections containing items, used by the Spec Writer feature.

## Route Structure

All endpoints nested under: `/admin/projects/:projectId/specs`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/admin/projects/:projectId/specs` | List specs (manifest only) |
| POST | `/admin/projects/:projectId/specs` | Create new spec |
| GET | `/admin/projects/:projectId/specs/:specSlug` | Get full spec by slug |
| PUT | `/admin/projects/:projectId/specs/:specSlug` | Update spec (with optimistic concurrency) |
| DELETE | `/admin/projects/:projectId/specs/:specSlug` | Delete spec |

## Implementation Steps

### Step 1: Add Zod Schemas

**File:** `packages/shared/src/schemas/specs.ts` (new file)

```typescript
import { z } from 'zod';

export const SpecSectionKindSchema = z.enum([
  'goals',
  'non-goals',
  'features',
  'constraints',
  'open-questions',
  'data-models',
  'integrations',
  'dependencies',
  'risks',
  'testing',
]);

export const SpecItemStatusSchema = z.enum(['draft', 'approved', 'deferred']);

export const SpecItemSchema = z.object({
  id: z.string(),
  summary: z.string(),
  body: z.string(),
  status: SpecItemStatusSchema,
  order: z.number(),
});

export const SpecSectionSchema = z.object({
  id: z.string(),
  kind: SpecSectionKindSchema,
  label: z.string(),
  order: z.number(),
  items: z.array(SpecItemSchema),
});

export const SpecMetadataSchema = z.object({
  projectId: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  createdBy: z.string(),
  updatedBy: z.string(),
  sessionId: z.string().nullable(),
});

export const SpecDocumentSchema = z.object({
  schemaVersion: z.number(),
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  version: z.string(),
  rev: z.number(),
  overview: z.string(),
  sections: z.array(SpecSectionSchema),
  metadata: SpecMetadataSchema,
});

// API request/response schemas
export const CreateSpecRequestSchema = z.object({
  title: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/).optional(),
});

export const UpdateSpecRequestSchema = z.object({
  spec: SpecDocumentSchema,
  rev: z.number(),
});

export const SpecManifestSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  version: z.string(),
  rev: z.number(),
  updatedAt: z.number(),
  sessionId: z.string().nullable(),
});

// Type exports
export type SpecSectionKind = z.infer<typeof SpecSectionKindSchema>;
export type SpecItemStatus = z.infer<typeof SpecItemStatusSchema>;
export type SpecItem = z.infer<typeof SpecItemSchema>;
export type SpecSection = z.infer<typeof SpecSectionSchema>;
export type SpecMetadata = z.infer<typeof SpecMetadataSchema>;
export type SpecDocument = z.infer<typeof SpecDocumentSchema>;
export type SpecManifest = z.infer<typeof SpecManifestSchema>;
export type CreateSpecRequest = z.infer<typeof CreateSpecRequestSchema>;
export type UpdateSpecRequest = z.infer<typeof UpdateSpecRequestSchema>;
```

**Update:** `packages/shared/src/schemas/index.ts` - export new schemas

---

### Step 2: Create Database Migration

**File:** `packages/control-plane/src/db/migrations/025-specs.ts`

```typescript
import type { Migration } from './index.js';

export const migration025: Migration = {
  version: 25,
  description: 'add specs table',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS specs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT '0.1.0',
        rev INTEGER NOT NULL DEFAULT 0,
        overview TEXT NOT NULL DEFAULT '',
        sections TEXT NOT NULL DEFAULT '[]',
        schema_version INTEGER NOT NULL DEFAULT 1,
        session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        UNIQUE(project_id, slug)
      );
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_specs_project_id ON specs(project_id);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_specs_updated_at ON specs(updated_at DESC);`);
  },
};
```

**Update:** `packages/control-plane/src/db/migrations/index.ts` - import and register migration025

---

### Step 3: Add Repository Interface

**File:** `packages/control-plane/src/repository-interfaces.ts` (append)

```typescript
import type { SpecDocument, SpecManifest, SpecSection } from '@lherron/shared';

export interface CreateSpecOptions {
  projectId: string;
  title: string;
  slug: string;
  createdBy: string;
}

export interface UpdateSpecOptions {
  title?: string;
  version?: string;
  overview?: string;
  sections?: SpecSection[];
  sessionId?: string | null;
  updatedBy: string;
}

export interface ISpecsRepository {
  getSpec(projectId: string, slug: string): SpecDocument | null;
  listSpecs(projectId: string): SpecManifest[];
  createSpec(options: CreateSpecOptions): SpecDocument;
  updateSpec(projectId: string, slug: string, expectedRev: number, patch: UpdateSpecOptions): SpecDocument;
  deleteSpec(projectId: string, slug: string): boolean;
}
```

---

### Step 4: Create Repository Implementation

**File:** `packages/control-plane/src/db/repositories/specs-repository.ts` (new file)

Key implementation details:
- `sections` stored as JSON string in SQLite
- `rev` incremented on each update
- `updateSpec` throws if `expectedRev` doesn't match current rev (409 Conflict)
- `createSpec` generates UUID for id, initializes default sections
- Unique constraint on (project_id, slug) enforced by DB

Default sections on create:
```typescript
const DEFAULT_SECTIONS: SpecSection[] = [
  { id: 'goals', kind: 'goals', label: 'Goals', order: 0, items: [] },
  { id: 'non-goals', kind: 'non-goals', label: 'Non-Goals', order: 1, items: [] },
  { id: 'features', kind: 'features', label: 'Features', order: 2, items: [] },
  { id: 'constraints', kind: 'constraints', label: 'Constraints', order: 3, items: [] },
  { id: 'open-questions', kind: 'open-questions', label: 'Open Questions', order: 4, items: [] },
];
```

**Update:** `packages/control-plane/src/db/repositories/index.ts` - export SpecsRepositoryDb

---

### Step 5: Create Admin Router

**File:** `packages/control-plane/src/admin-router/specs.ts` (new file)

```typescript
export function registerAdminSpecsRoutes(router: Router, deps: AdminRouterDeps): void {
  // GET /admin/projects/:projectId/specs - list specs
  // POST /admin/projects/:projectId/specs - create spec
  // GET /admin/projects/:projectId/specs/:specSlug - get spec
  // PUT /admin/projects/:projectId/specs/:specSlug - update spec
  // DELETE /admin/projects/:projectId/specs/:specSlug - delete spec
}
```

Route implementation notes:
- All routes check `if (!deps.specsRepo) return res.status(503)`
- GET single spec sets `ETag` header with rev value
- PUT requires `If-Match` header matching current rev
- PUT returns 409 if rev mismatch with `{ error, currentRev, providedRev }`
- POST returns 409 if slug already exists
- Slug auto-derived from title if not provided: `title.toLowerCase().replace(/[^a-z0-9]+/g, '-')`
- Actor from `x-wrkq-actor` header for audit trail

---

### Step 6: Wire Into Control Plane

**File:** `packages/control-plane/src/admin-router.ts`

1. Import `registerAdminSpecsRoutes` from `./admin-router/specs.js`
2. Call `registerAdminSpecsRoutes(router, deps)` in `createAdminRouter`

**File:** `packages/control-plane/src/admin-router/shared.ts`

Add to `AdminRouterDeps`:
```typescript
specsRepo?: ISpecsRepository;
```

**File:** `packages/control-plane/src/index.ts`

1. Import `SpecsRepositoryDb` from repositories
2. Initialize: `const specsRepo = new SpecsRepositoryDb(db);`
3. Add to deps object: `specsRepo`

---

### Step 7: Add Tests

**File:** `packages/control-plane/src/tests/specs-repository.test.ts` (new file)

Test cases:
- Create spec with auto-generated slug
- Create spec with explicit slug
- Create spec - slug conflict returns error
- Get spec by slug
- Get spec - not found returns null
- List specs for project (empty)
- List specs for project (with specs)
- Update spec - success
- Update spec - rev mismatch throws
- Update spec - not found throws
- Delete spec - success
- Delete spec - not found returns false

**File:** `tests/integration/specs-api.test.js` (new file)

Test cases:
- List specs (empty project)
- Create spec
- Create spec - duplicate slug returns 409
- Get spec by slug
- Get spec - ETag header present
- Update spec with matching If-Match
- Update spec - missing If-Match returns 400
- Update spec - stale If-Match returns 409
- Delete spec
- Delete spec - not found returns 404

---

## File Summary

| File | Action | Description |
|------|--------|-------------|
| `packages/shared/src/schemas/specs.ts` | CREATE | Zod schemas and types |
| `packages/shared/src/schemas/index.ts` | MODIFY | Export specs schemas |
| `packages/control-plane/src/db/migrations/025-specs.ts` | CREATE | Database migration |
| `packages/control-plane/src/db/migrations/index.ts` | MODIFY | Register migration |
| `packages/control-plane/src/repository-interfaces.ts` | MODIFY | Add ISpecsRepository |
| `packages/control-plane/src/db/repositories/specs-repository.ts` | CREATE | SQLite repository |
| `packages/control-plane/src/db/repositories/index.ts` | MODIFY | Export repository |
| `packages/control-plane/src/admin-router/specs.ts` | CREATE | Express routes |
| `packages/control-plane/src/admin-router.ts` | MODIFY | Register routes |
| `packages/control-plane/src/admin-router/shared.ts` | MODIFY | Add to deps interface |
| `packages/control-plane/src/index.ts` | MODIFY | Initialize and wire repo |
| `packages/control-plane/src/tests/specs-repository.test.ts` | CREATE | Unit tests |
| `tests/integration/specs-api.test.js` | CREATE | Integration tests |

---

## Dependencies

- No new npm dependencies required
- Uses existing: zod, better-sqlite3, express

## Risks & Mitigations

1. **Schema evolution**: `schema_version` field allows future migrations
2. **Large sections array**: JSON stored as TEXT; may need pagination for very large specs
3. **Concurrent edits**: `rev` field with If-Match header provides optimistic locking

## Estimated Complexity

- 6 new files, 5 modified files
- ~400 lines of new code
- Follows established patterns from work-items and project-rosters

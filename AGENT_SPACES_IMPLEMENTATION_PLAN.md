# Agent Spaces Implementation Plan

> Implementation plan for extracting space code management from control-plane into standalone packages

## Executive Summary

This plan outlines the implementation of two new packages:
1. **`@lherron/agent-spaces`** - Core library for catalog/space management
2. **`@lherron/asp-cli`** - CLI tool for standalone use with Claude Code

The goal is to enable composable expertise modules that can be:
- Used standalone with Claude Code via `asp run dnd,imagegen,animestyles`
- Reused by Rex control-plane for Discord/Slack gateway integration
- Distributed as `.aspk` archive files

## Architecture Overview

### Current State (Control-Plane)

```
control-plane/
├── registry.ts              # SpaceConfig with embedded code
├── catalog/
│   ├── skill-catalog-store.ts
│   ├── hook-catalog-store.ts
│   └── tool-catalog-store.ts
├── space-code-store.ts
├── space-code-materializer.ts
├── injection-registry.ts
└── skills/frontmatter.ts
```

**Issues with current model:**
- Code embedded in SpaceConfig (not composable)
- Catalog tightly coupled to control-plane paths
- No standalone CLI for local use
- No multi-space composition support

### Target State

```
packages/
├── agent-spaces/           # @lherron/agent-spaces - Core library
│   ├── catalog/            # Catalog stores (skill, hook, tool, command)
│   ├── space/              # SpaceStore with refs + local model
│   ├── materializer/       # Plugin format output + merge
│   ├── parser/             # Frontmatter, TypeScript validation
│   ├── archive/            # Pack/unpack .aspk files
│   └── fs/                 # Atomic filesystem utilities
│
├── asp-cli/                # @lherron/asp-cli - CLI tool
│   └── commands/           # init, use, drop, list, build, run, catalog, pack/unpack
│
└── control-plane/          # Updated to consume agent-spaces
    └── (simplified, delegates to agent-spaces)
```

### Key Concept Changes

| Current | New |
|---------|-----|
| `SpaceConfig.code: { skills, hooks, tools }` | `space.json: { refs: [...], local: {...} }` |
| Embedded code in registry | Catalog references + local overrides |
| Single space per session | Multiple spaces composed at runtime |
| Control-plane specific | Standalone + control-plane compatible |

## Phase 1: Create agent-spaces Package

### 1.1 Package Setup

**Files to create:**
```
packages/agent-spaces/
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts
│   ├── types.ts
│   └── errors.ts
```

**Dependencies:**
- `@lherron/shared` (types only)
- `zod` (validation)
- `gray-matter` (frontmatter parsing)
- `esbuild` (TypeScript transpilation)

**No dependency on:**
- `@lherron/protocol`
- `@lherron/control-plane`
- Express, ws, or any runtime-specific packages

### 1.2 Catalog Stores

Port existing catalog stores with improved API:

**SkillCatalogStore** (`catalog/skill-store.ts`)
```typescript
export class SkillCatalogStore {
  constructor(options: { rootDir: string });

  // Core operations
  readMarkdown(skillId: string): Promise<string>;
  writeMarkdown(skillId: string, markdown: string): Promise<string>; // returns contentHash
  hasSkill(skillId: string): Promise<boolean>;
  listSkills(): Promise<string[]>;

  // Resource management
  writeResource(skillId: string, resourcePath: string, content: Buffer): Promise<SkillResource>;
  listResources(skillId: string): Promise<SkillResource[]>;

  // Bulk operations
  copyToDir(skillId: string, destDir: string): Promise<void>;
  syncFromDir(skillId: string, sourceDir: string): Promise<SkillResource[]>;
}
```

**HookCatalogStore** (`catalog/hook-store.ts`)
```typescript
export class HookCatalogStore {
  constructor(options: { rootDir: string });

  readHook(hookId: string): Promise<{ typescript: string; meta: HookMeta }>;
  writeHook(input: HookWriteInput): Promise<HookMeta>;
  hasHook(hookId: string): Promise<boolean>;
  listHooks(): Promise<string[]>;
}
```

**ToolCatalogStore** (`catalog/tool-store.ts`)
```typescript
export class ToolCatalogStore {
  constructor(options: { rootDir: string });

  readTool(toolId: string): Promise<{ typescript: string; meta: ToolMeta }>;
  writeTool(input: ToolWriteInput): Promise<ToolMeta>;
  hasTool(toolId: string): Promise<boolean>;
  listTools(): Promise<string[]>;
}
```

**CommandCatalogStore** (`catalog/command-store.ts`) - NEW
```typescript
export class CommandCatalogStore {
  constructor(options: { rootDir: string });

  readCommand(commandId: string): Promise<{ markdown: string; meta: CommandMeta }>;
  writeCommand(input: CommandWriteInput): Promise<CommandMeta>;
  hasCommand(commandId: string): Promise<boolean>;
  listCommands(): Promise<string[]>;
}
```

**Catalog Facade** (`catalog/index.ts`)
```typescript
export class Catalog {
  constructor(options: { rootDir: string });

  readonly skills: SkillCatalogStore;
  readonly hooks: HookCatalogStore;
  readonly tools: ToolCatalogStore;
  readonly commands: CommandCatalogStore;

  // Cross-store operations
  promote(spaceStore: SpaceStore, codeId: string): Promise<string>;
  inject(spaceStore: SpaceStore, catalogId: string): Promise<string>;
}
```

### 1.3 SpaceStore

Implement the new refs + local model:

**SpaceStore** (`space/space-store.ts`)
```typescript
export class SpaceStore {
  constructor(options: {
    name: string;
    rootDir: string;
    catalog: Catalog;
  });

  readonly name: string;
  readonly rootDir: string;

  // Catalog references
  use(catalogRef: string): Promise<void>;           // asp use skill:code-review
  use(catalogRefs: string[]): Promise<void>;        // asp use skill:foo skill:bar
  drop(catalogRef: string): Promise<boolean>;       // asp drop skill:code-review
  listRefs(): CatalogRef[];

  // Local code (space-specific)
  addLocalSkill(input: SkillInput): Promise<LocalSkillCode>;
  addLocalHook(input: HookInput): Promise<LocalHookCode>;
  addLocalTool(input: ToolInput): Promise<LocalToolCode>;
  addLocalCommand(input: CommandInput): Promise<LocalCommandCode>;
  removeLocal(name: string): boolean;
  listLocal(): LocalCode[];

  // Resolved view
  resolve(): ResolvedSpace;

  // Persistence
  load(): Promise<void>;
  save(): Promise<void>;
}
```

**Space Configuration** (`.asp/space.json`)
```typescript
interface SpaceJson {
  version: 1;
  name: string;
  description?: string;

  refs: CatalogRef[];  // References to catalog items

  local: {
    skills: LocalSkillEntry[];
    hooks: LocalHookEntry[];
    tools: LocalToolEntry[];
    commands: LocalCommandEntry[];
  };
}
```

### 1.4 Materializer

Plugin format output with multi-space merge support:

**Materializer** (`materializer/materializer.ts`)
```typescript
export class Materializer {
  constructor(options: { catalog?: Catalog });

  // Build: transpile TS, generate plugin files
  build(spaceStore: SpaceStore, options?: BuildOptions): Promise<BuildManifest>;

  // Resolve: preview merge without writing
  resolve(spaces: SpaceStore[]): ResolvedMerge;

  // Materialize: write plugin directory
  materialize(
    spaces: SpaceStore | SpaceStore[],
    options: MaterializeOptions
  ): Promise<MaterializeManifest>;

  // Dematerialize: sync filesystem back to store
  dematerialize(
    spaceStore: SpaceStore,
    options: DematerializeOptions
  ): Promise<DematerializeResult>;
}
```

**Plugin Format** (`materializer/plugin-format.ts`)
```typescript
// Generate .claude-plugin/plugin.json
export function generatePluginManifest(resolved: ResolvedSpace): PluginManifest;

// Generate hooks/hooks.json
export function generateHooksConfig(hooks: SpaceHookCode[]): HooksConfig;

// Merge multiple spaces with conflict resolution
export function mergeSpaces(spaces: ResolvedSpace[]): MergedSpace;
```

**Build Output Structure:**
```
output-dir/
├── .claude-plugin/
│   └── plugin.json
├── skills/
│   └── {name}/
│       ├── SKILL.md
│       └── [resources...]
├── commands/
│   └── {name}.md
├── hooks/
│   ├── hooks.json           # Generated config
│   └── compiled/            # Transpiled JS
│       └── *.js
└── .asp/
    ├── space.json           # Original space config
    └── manifest.json        # Build manifest
```

### 1.5 Parser Utilities

**Frontmatter Parser** (`parser/frontmatter.ts`)
```typescript
export function parseSkillFrontmatter(markdown: string): ParsedSkillFrontmatter;
export function parseCommandFrontmatter(markdown: string): ParsedCommandFrontmatter;
export function parseHookMetadata(typescript: string): ParsedHookMeta;
export function parseToolMetadata(typescript: string): ParsedToolMeta;
```

**TypeScript Validator** (`parser/typescript.ts`)
```typescript
export function validateTypeScript(source: string): ValidationResult;
export function transpileTypeScript(source: string, options?: TranspileOptions): string;
export function extractJSDocMetadata(source: string): JSDocMetadata;
```

### 1.6 Archive Format

**Pack/Unpack** (`archive/pack.ts`, `archive/unpack.ts`)
```typescript
export async function packSpace(spaceDir: string, outputPath: string): Promise<void>;
export async function unpackSpace(archivePath: string, outputDir: string): Promise<void>;
export async function validateArchive(archivePath: string): Promise<ValidationResult>;
```

**Archive Structure (.aspk):**
```
space.aspk (tar.gz)
├── .claude-plugin/
│   └── plugin.json
├── skills/
├── commands/
├── hooks/
├── tools/
├── .asp/
│   └── space.json
└── META/
    ├── version
    ├── created_at
    ├── created_by
    └── checksum.sha256
```

### 1.7 Filesystem Utilities

**Atomic Operations** (`fs/atomic.ts`)
```typescript
export async function atomicWrite(filePath: string, content: string | Buffer): Promise<void>;
export async function atomicWriteJson<T>(filePath: string, data: T): Promise<void>;
export async function ensureDir(dirPath: string): Promise<void>;
export function computeContentHash(content: string | Buffer): string;
```

### 1.8 Type Definitions

**Core Types** (`types.ts`)
```typescript
// Catalog references
export interface CatalogRef {
  catalog: string;  // e.g., "skill:code-review", "hook:pre-commit"
}

// Resolved space (refs + local merged)
export interface ResolvedSpace {
  name: string;
  skills: SpaceSkillCode[];
  hooks: SpaceHookCode[];
  tools: SpaceToolCode[];
  commands: SpaceCommandCode[];
}

// Merge result with conflict tracking
export interface ResolvedMerge {
  skills: Array<{ source: string; item: SpaceSkillCode }>;
  hooks: Array<{ source: string; item: SpaceHookCode }>;
  tools: Array<{ source: string; item: SpaceToolCode }>;
  commands: Array<{ source: string; item: SpaceCommandCode }>;
  conflicts: MergeConflict[];
  summary: MergeSummary;
}

// Catalog metadata types
export interface SkillMeta {
  skillId: string;
  name: string;
  description?: string;
  contentHash: string;
  createdAt: number;
  updatedAt: number;
}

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

export interface ToolMeta {
  toolId: string;
  name: string;
  description: string;
  schema: JSONSchema;
  contentHash: string;
  createdAt: number;
  updatedAt: number;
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
```

## Phase 2: Create asp-cli Package

### 2.1 Package Setup

**Files to create:**
```
packages/asp-cli/
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts              # CLI entry point
│   ├── config.ts             # Environment/config loading
│   └── commands/
│       ├── init.ts
│       ├── use.ts
│       ├── drop.ts
│       ├── list.ts
│       ├── build.ts
│       ├── run.ts
│       ├── catalog.ts
│       ├── pack.ts
│       ├── unpack.ts
│       ├── resolve.ts
│       └── spaces.ts
```

**Dependencies:**
- `@lherron/agent-spaces`
- `commander` (CLI framework)
- `chalk` (terminal colors)
- `ora` (spinners)

### 2.2 CLI Commands

**Space Management:**
```bash
asp init <space-name>              # Create new space
asp init <space-name> --dir ./local

asp use <catalog-item>...          # Add catalog items to space
asp use skill:code-review skill:testing
asp use hook:pre-commit command:commit

asp drop <item-name>               # Remove from space
asp drop skill:code-review

asp list                           # List space contents
asp list skills
asp list hooks
asp list --json

asp spaces                         # List all spaces
asp spaces --json
```

**Catalog Management:**
```bash
asp catalog list                   # List all catalog items
asp catalog list skills
asp catalog list --json

asp catalog add skill <name> [--file SKILL.md]
asp catalog add hook <name> --events "PreToolUse" [--file hook.ts]
asp catalog add tool <name> --schema schema.json [--file tool.ts]
asp catalog add command <name> [--file command.md]

asp catalog remove <item-name>
```

**Build & Run:**
```bash
asp build <space-name>             # Transpile TS hooks/tools
asp build coding --watch

asp resolve <space1>,<space2>      # Preview merge
asp resolve dnd,imagegen --json

asp run <space-name>               # Single space
asp run coding

asp run <space1>,<space2>,...      # Composed spaces
asp run dnd,imagegen,animestyles

asp run coding "Review the auth module"  # With prompt
asp run coding --resume            # Resume session
```

**Archive:**
```bash
asp pack <space-name> [--output space.aspk]
asp unpack <archive.aspk> [--name new-space-name]
```

### 2.3 Run Implementation

**`asp run` flow:**
1. Parse space list (comma-separated or multiple args)
2. Resolve each space (name → path)
3. Build each space (transpile TS)
4. Merge spaces into temp directory
5. Execute: `claude --plugin-dir /tmp/asp-merged-xyz`
6. Clean up temp directory on exit

**Space Resolution Order:**
1. Named spaces: `~/.asp/spaces/<name>/`
2. Local paths: `./path/to/space/`
3. Absolute paths: `/path/to/space/`

### 2.4 Configuration

**Default Paths:**
```
~/.asp/
├── catalog/              # Global catalog
│   ├── skills/
│   ├── hooks/
│   ├── tools/
│   └── commands/
├── spaces/               # Named spaces
│   ├── coding/
│   ├── dnd/
│   └── imagegen/
└── config.json           # Optional config
```

**Environment Variables:**
```bash
ASP_CATALOG_DIR=~/.asp/catalog    # Catalog location
ASP_SPACES_DIR=~/.asp/spaces      # Spaces location
ASP_TEMP_DIR=/tmp/asp             # Temp materialization dir
```

## Phase 3: Update Control-Plane

### 3.1 Add Dependency

```json
// packages/control-plane/package.json
{
  "dependencies": {
    "@lherron/agent-spaces": "workspace:*"
  }
}
```

### 3.2 Update Binding Model

**Current:**
```typescript
interface Binding {
  bindingId: string;
  gatewayId: GatewayId;
  conversation: ConversationRef;
  spaceId: SpaceId;           // Single space reference
  createdAt: number;
}

interface SpaceConfig {
  spaceId: SpaceId;
  rootDir: string;
  code: {                      // Embedded code
    skills: SpaceSkillCode[];
    hooks: SpaceHookCode[];
    tools: SpaceToolCode[];
  };
}
```

**New:**
```typescript
interface Binding {
  bindingId: string;
  gatewayId: GatewayId;
  conversation: ConversationRef;
  spaces: string[];            // Composable space names
  rootDir: string;             // Working directory
  sessionBackend?: SessionBackendConfig;
  createdAt: number;
}
// SpaceConfig with embedded code is removed
// Spaces now live in ~/.asp/spaces/ as agent-spaces SpaceStores
```

### 3.3 Update Session Backend Integration

**Run Start Flow:**
```typescript
async startRun(binding: Binding, input: NormalizedInput) {
  // 1. Load referenced spaces from agent-spaces
  const spaces = await Promise.all(
    binding.spaces.map(name => this.loadSpace(name))
  );

  // 2. Materialize merged spaces
  const tempDir = path.join(os.tmpdir(), `rex-${randomUUID()}`);
  await this.materializer.materialize(spaces, {
    outputDir: tempDir,
    format: 'plugin',
  });

  // 3. Start session with plugin dir
  const session = await this.sessionBackend.start({
    pluginDir: tempDir,
    rootDir: binding.rootDir,
    // ...
  });
}
```

### 3.4 Migration Strategy

**Approach: Greenfield, No Migration**

The AGENT_SPACES_SPEC.md specifies this is a greenfield implementation:
- Control-plane continues using existing `SpaceConfig.code` model during development
- Once agent-spaces is complete, control-plane switches to the new model
- No data migration needed - users create new spaces using `asp` CLI

**Coexistence Period:**
1. Phase 1-2: Build agent-spaces + asp-cli
2. Phase 3: Control-plane adds agent-spaces as optional dependency
3. Phase 4: New bindings use `spaces: string[]` model
4. Future: Deprecate embedded code model

## Phase 4: Testing

### 4.1 Unit Tests

**Catalog Stores:**
```typescript
describe('SkillCatalogStore', () => {
  it('reads and writes skill markdown');
  it('manages skill resources');
  it('computes content hashes');
  it('lists all skills');
});

describe('HookCatalogStore', () => {
  it('reads and writes hook typescript');
  it('validates hook metadata');
  it('stores hook events list');
});

describe('CommandCatalogStore', () => {
  it('parses command frontmatter');
  it('extracts allowed tools');
});
```

**SpaceStore:**
```typescript
describe('SpaceStore', () => {
  it('uses catalog references');
  it('drops catalog references');
  it('adds local skills');
  it('resolves refs + local');
  it('persists to space.json');
});
```

**Materializer:**
```typescript
describe('Materializer', () => {
  it('builds single space');
  it('merges multiple spaces');
  it('resolves naming conflicts');
  it('generates plugin.json');
  it('generates hooks.json');
  it('transpiles TypeScript');
});
```

### 4.2 Integration Tests

```typescript
describe('asp CLI', () => {
  it('creates new space with asp init');
  it('adds catalog items with asp use');
  it('builds space with asp build');
  it('resolves multi-space merge');
  it('packs and unpacks archives');
});
```

### 4.3 E2E Tests

```typescript
describe('E2E: asp run', () => {
  it('runs single space with claude');
  it('runs composed spaces');
  it('cleans up temp directories');
});

describe('E2E: Control-plane integration', () => {
  it('starts session with composed spaces');
  it('shares catalog with asp CLI');
});
```

## Implementation Order

### Week 1: Foundation
1. Create `packages/agent-spaces/` package structure
2. Implement `fs/atomic.ts` utilities
3. Implement `types.ts` core type definitions
4. Port `SkillCatalogStore` from control-plane

### Week 2: Catalog Stores
5. Implement `HookCatalogStore`
6. Implement `ToolCatalogStore`
7. Implement `CommandCatalogStore` (new)
8. Create `Catalog` facade
9. Unit tests for all catalog stores

### Week 3: SpaceStore
10. Implement `SpaceStore` with refs + local model
11. Implement space.json persistence
12. Implement catalog resolution
13. Unit tests for SpaceStore

### Week 4: Materializer
14. Implement `Materializer.build()` (single space)
15. Implement plugin format generation
16. Implement TypeScript transpilation
17. Unit tests for single-space materialization

### Week 5: Multi-Space Merge
18. Implement `Materializer.resolve()` (preview)
19. Implement `Materializer.materialize()` (multi-space)
20. Implement conflict resolution
21. Unit tests for merge behavior

### Week 6: Archive & Parsers
22. Implement `packSpace()` and `unpackSpace()`
23. Implement frontmatter parser
24. Implement TypeScript metadata extraction
25. Unit tests for archive format

### Week 7: asp-cli
26. Create `packages/asp-cli/` package structure
27. Implement `asp init`, `asp use`, `asp drop`
28. Implement `asp list`, `asp spaces`
29. Implement `asp catalog` commands

### Week 8: asp-cli Build & Run
30. Implement `asp build`
31. Implement `asp resolve`
32. Implement `asp run` (single + composed)
33. Implement `asp pack`, `asp unpack`

### Week 9: Control-Plane Integration
34. Add agent-spaces dependency
35. Update Binding model
36. Update session backend integration
37. CLI updates (`rex bind --spaces`)

### Week 10: Testing & Documentation
38. Integration tests
39. E2E tests
40. Update README.md
41. Update CLAUDE.md

## Risk Mitigation

### Risk: TypeScript Transpilation Complexity
**Mitigation:** Use esbuild for fast, reliable transpilation. Start with simple single-file hooks; complex multi-file builds are post-MVP.

### Risk: Merge Conflict Edge Cases
**Mitigation:** Start with simple "last wins" strategy. Add conflict warnings but don't block. User can reorder spaces to control precedence.

### Risk: Claude Code Plugin Format Changes
**Mitigation:** Abstract plugin generation behind `plugin-format.ts`. If format changes, only one file needs updating.

### Risk: Catalog/Space State Corruption
**Mitigation:** All writes use atomic operations (write to temp, rename). Add integrity checking (post-MVP).

## Success Criteria

### MVP Complete When:
1. `asp init` creates new space
2. `asp catalog add` adds items to catalog
3. `asp use` adds catalog refs to space
4. `asp build` transpiles hooks
5. `asp run` executes single space with Claude Code
6. `asp run a,b,c` merges and executes multiple spaces
7. `asp pack/unpack` creates/extracts archives
8. Control-plane can start sessions with composed spaces

### Quality Gates:
- All unit tests pass
- All integration tests pass
- TypeScript strict mode, no errors
- Biome lint passes
- No circular dependencies between packages

## Open Questions (To Resolve During Implementation)

1. **Temp directory lifecycle:** Delete immediately on exit or keep for debugging?
   - Recommendation: Keep for 1 hour, add `asp clean` command

2. **Catalog versioning:** Should items support versions?
   - Recommendation: Start simple (always latest), add versioning post-MVP

3. **Hook stdin format:** Need to verify compatibility with Claude Code hooks
   - Action: Test with actual Claude Code hook events

4. **Command execution:** How do commands trigger?
   - Answer: Via Claude Code plugin system, just need correct file structure

5. **Tool execution:** Deferred per spec, but need clear boundary
   - Answer: Store schema only, execution is runtime-specific

## Appendix: File-by-File Mapping

### Files to Port from Control-Plane

| Source | Destination | Changes |
|--------|-------------|---------|
| `catalog/skill-catalog-store.ts` | `agent-spaces/catalog/skill-store.ts` | Remove CP dependencies |
| `catalog/hook-catalog-store.ts` | `agent-spaces/catalog/hook-store.ts` | Remove CP dependencies |
| `catalog/tool-catalog-store.ts` | `agent-spaces/catalog/tool-store.ts` | Remove CP dependencies |
| `skills/frontmatter.ts` | `agent-spaces/parser/frontmatter.ts` | Generalize |
| `space-code-materializer.ts` | `agent-spaces/materializer/materializer.ts` | New merge support |

### New Files to Create

| File | Purpose |
|------|---------|
| `agent-spaces/catalog/command-store.ts` | Command catalog (new) |
| `agent-spaces/space/space-store.ts` | Refs + local model |
| `agent-spaces/materializer/plugin-format.ts` | Plugin manifest generation |
| `agent-spaces/archive/pack.ts` | Archive creation |
| `agent-spaces/archive/unpack.ts` | Archive extraction |
| `asp-cli/commands/*.ts` | All CLI commands |

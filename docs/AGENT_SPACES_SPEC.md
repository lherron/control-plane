# Agent Spaces Specification

> Extracting space code management from control-plane into a standalone package for use with Claude Code and other coding agents.

## Overview

The `@lherron/agent-spaces` package extracts the catalog/storage system from control-plane, enabling:

1. **Standalone use** with Claude Code via the `asp` CLI
2. **Reuse** by control-plane and other agent orchestrators
3. **Plugin-compatible output** for native Claude Code integration
4. **Composable expertise modules** that can be layered at runtime

## Core Concept: Catalog + Composable Spaces

```
┌─────────────────────────────────────────────────────────────────────┐
│                           CATALOG                                    │
│                      (Global Library)                                │
│                                                                      │
│   ~/.asp/catalog/                                                    │
│   ├── skills/     (reusable skill definitions)                       │
│   ├── commands/   (reusable slash commands)                          │
│   ├── hooks/      (reusable hook definitions)                        │
│   └── tools/      (reusable tool definitions)                        │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              │ spaces select from catalog
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                           SPACES                                     │
│                  (Curated Selections)                                │
│                                                                      │
│   ~/.asp/spaces/                                                     │
│   ├── dnd/           (campaign lore, characters, world-building)     │
│   ├── imagegen/      (image prompting skills, model-specific tips)   │
│   ├── animestyles/   (anime art style knowledge)                     │
│   ├── coding/        (code review, testing, linting hooks)           │
│   └── writing/       (fiction, dialogue, pacing skills)              │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              │ compose at runtime
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     asp run dnd,imagegen,animestyles                 │
│                                                                      │
│   Merges all three spaces → single materialized plugin directory     │
│   Claude gets combined expertise for cross-domain tasks              │
└─────────────────────────────────────────────────────────────────────┘
```

### Spaces as Modular Expertise

A **space** is a curated selection of skills, hooks, tools, and commands for a specific domain or capability:

| Space | Contains | Purpose |
|-------|----------|---------|
| `dnd` | Campaign skills, character sheets, world lore | Domain knowledge |
| `imagegen` | Prompting skills, model-specific hooks | Capability module |
| `animestyles` | Style reference skills, examples | Domain knowledge |
| `coding` | Code review skills, linting hooks | Capability + workflow |
| `writing` | Fiction skills, editing hooks | Capability module |

### Composition Examples

**Single domain:**
```bash
asp run dnd
> "Remind me about the rivalry between House Valdris and the Iron Circle"
```

**Cross-domain composition:**
```bash
asp run dnd,imagegen,animestyles
> "Generate a portrait of Kira the half-elf ranger in Studio Ghibli style"

# Claude has:
# - dnd: knows Kira's appearance, gear, personality, backstory
# - imagegen: knows how to structure prompts for image models
# - animestyles: knows Ghibli's soft colors, rounded features, nature themes
```

**Different combinations for different tasks:**
```bash
asp run dnd,writing
> "Write a short story about the fall of the Sunspire Kingdom"

asp run imagegen,animestyles
> "Create a cyberpunk cityscape in Akira style"

asp run coding,writing
> "Write documentation for the authentication module"
```

## Key Insight: Spaces ARE Plugins

Claude Code has a native plugin system with:
- `.claude-plugin/plugin.json` manifest
- `skills/` directory with `SKILL.md` files
- `hooks/hooks.json` configuration
- `.mcp.json` for MCP server tools
- `commands/` for slash commands
- `agents/` for subagents

**Spaces ARE plugins** with additional capabilities:
- Catalog/library layer for reusability across projects
- Composable at runtime (merge multiple spaces)
- TypeScript authoring for hooks/tools with build step
- Archive-based distribution (alternative to marketplaces)

## Claude Code Integration Points

### CLI Options for Custom Configuration

| Option | Purpose |
|--------|---------|
| `--plugin-dir <path>` | Load plugin from directory (primary integration) |
| `--settings <file-or-json>` | Load additional settings (merges with existing) |
| `--setting-sources <sources>` | Control which sources load: `user`, `project`, `local` |
| `--mcp-config <configs...>` | Load MCP servers from JSON files |
| `--strict-mcp-config` | Only use MCP from `--mcp-config` |
| `--append-system-prompt <prompt>` | Add to system prompt |
| `--add-dir <directories...>` | Allow tool access to additional directories |

### Primary Integration: `--plugin-dir`

```bash
# asp run internally:
# 1. Merges specified spaces into a temp directory
# 2. Runs claude with the merged result

asp run dnd,imagegen,animestyles
# Internally executes:
claude --plugin-dir /tmp/asp-merged-xyz123
```

This loads the merged spaces as a native Claude Code plugin, getting all plugin features for free.

## Package Architecture

### New Packages

```
packages/
├── agent-spaces/              # @lherron/agent-spaces - Core library
│   ├── src/
│   │   ├── index.ts
│   │   ├── catalog/
│   │   │   ├── skill-store.ts
│   │   │   ├── hook-store.ts
│   │   │   ├── tool-store.ts
│   │   │   └── index.ts
│   │   ├── space/
│   │   │   ├── space-store.ts
│   │   │   ├── space-config.ts
│   │   │   └── index.ts
│   │   ├── materializer/
│   │   │   ├── materializer.ts
│   │   │   ├── plugin-format.ts
│   │   │   ├── manifest.ts
│   │   │   └── index.ts
│   │   ├── parser/
│   │   │   ├── frontmatter.ts
│   │   │   ├── typescript.ts
│   │   │   └── index.ts
│   │   ├── integrity/
│   │   │   └── checker.ts
│   │   ├── archive/
│   │   │   ├── pack.ts
│   │   │   └── unpack.ts
│   │   └── fs/
│   │       ├── atomic.ts
│   │       └── utils.ts
│   └── package.json
│
└── asp-cli/                   # @lherron/asp-cli - CLI tool
    ├── src/
    │   ├── index.ts
    │   ├── commands/
    │   │   ├── init.ts
    │   │   ├── add.ts
    │   │   ├── remove.ts
    │   │   ├── list.ts
    │   │   ├── build.ts
    │   │   ├── pack.ts
    │   │   ├── unpack.ts
    │   │   ├── run.ts
    │   │   ├── catalog.ts
    │   │   └── config.ts
    │   └── utils/
    │       ├── claude-code.ts
    │       └── paths.ts
    └── package.json
```

### Dependency Flow

```
                    @lherron/shared
                          │
            ┌─────────────┼─────────────┐
            │             │             │
            ▼             ▼             ▼
    @lherron/agent-spaces │     @lherron/protocol
            │             │             │
            │             │             │
            ▼             ▼             ▼
    @lherron/asp-cli    @lherron/control-plane
                                │
                    ┌───────────┼───────────┐
                    ▼           ▼           ▼
            session-pi   session-sdk   gateway-*
```

## Space Directory Structure

### Plugin-Compatible Layout

```
my-space/
├── .claude-plugin/
│   └── plugin.json           # Standard plugin manifest
├── skills/
│   └── {name}/
│       ├── SKILL.md          # Standard plugin skills
│       └── [resources...]    # Supporting files
├── commands/                  # Slash commands (first-class)
│   └── {name}.md             # Command definition with frontmatter
├── agents/                    # Optional: subagents (passthrough)
│   └── *.md
├── hooks/
│   ├── hooks.json            # Generated: plugin-compatible config
│   └── src/                  # Source: TypeScript hooks
│       └── *.ts
├── tools/
│   └── src/                  # Source: TypeScript tools
│       └── *.ts
└── .asp/
    ├── space.json            # ASP-specific metadata
    ├── compiled/             # Transpiled hooks
    │   └── hooks/
    │       └── *.js
    └── cache/
```

### Generated `plugin.json`

```json
{
  "name": "my-space",
  "version": "1.0.0",
  "description": "Generated by asp",
  "skills": "./skills/",
  "commands": "./commands/",
  "hooks": "./hooks/hooks.json"
}
```

### Generated `hooks/hooks.json`

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "node ${CLAUDE_PLUGIN_ROOT}/.asp/compiled/hooks/pre-tool.js",
            "timeout": 30000
          }
        ]
      }
    ]
  }
}
```

### ASP Metadata: `.asp/space.json`

A space is primarily a **selection of catalog items** with optional local overrides:

```json
{
  "version": 1,
  "name": "dnd",
  "description": "D&D campaign setting with characters and lore",

  "refs": [
    { "catalog": "skill:campaign-history" },
    { "catalog": "skill:character-sheets" },
    { "catalog": "skill:world-map" },
    { "catalog": "skill:factions" },
    { "catalog": "command:roll-dice" }
  ],

  "local": {
    "skills": [
      {
        "name": "session-notes",
        "path": "skills/session-notes/SKILL.md",
        "description": "Notes from recent sessions (space-local, not in catalog)"
      }
    ],
    "commands": [],
    "hooks": [],
    "tools": []
  }
}
```

**Key distinction:**
- `refs` - References to catalog items (shared across spaces)
- `local` - Items defined only in this space (not in catalog)

### Example: Coding Space

```json
{
  "version": 1,
  "name": "coding",
  "description": "Code review, testing, and linting workflows",

  "refs": [
    { "catalog": "skill:code-review" },
    { "catalog": "skill:test-writer" },
    { "catalog": "command:commit" },
    { "catalog": "command:review-pr" },
    { "catalog": "hook:pre-commit-lint" },
    { "catalog": "hook:post-edit-format" }
  ],

  "local": {
    "skills": [],
    "commands": [],
    "hooks": [
      {
        "name": "project-specific-check",
        "path": "hooks/src/project-check.ts",
        "events": ["PreToolUse"]
      }
    ],
    "tools": []
  }
}
```

### Example: Image Generation Space

```json
{
  "version": 1,
  "name": "imagegen",
  "description": "Image generation prompting and model-specific tips",

  "refs": [
    { "catalog": "skill:flux-prompting" },
    { "catalog": "skill:gemini-image-tips" },
    { "catalog": "skill:composition-basics" },
    { "catalog": "tool:generate-image" }
  ],

  "local": {
    "skills": [],
    "hooks": [],
    "tools": [],
    "commands": []
  }
}
```

## Authoring Formats

### Hook Authoring Format

Hooks are authored in TypeScript and transpiled to JavaScript at build time. A hook receives input via stdin (JSON) and outputs control directives to stdout.

#### Hook Source Structure

```typescript
// hooks/src/pre-tool-check.ts

import type { HookInput, HookOutput } from '@lherron/agent-spaces/hooks';

/**
 * Hook metadata (extracted during build)
 * @hook
 * @events PreToolUse
 * @name pre-tool-check
 * @description Validates tool usage before execution
 * @timeout 30000
 */
export default async function hook(input: HookInput): Promise<HookOutput> {
  // input.event contains the hook event type
  // input.payload contains event-specific data

  if (input.event === 'PreToolUse') {
    const { tool_name, tool_input } = input.payload;

    // Example: block certain tools
    if (tool_name === 'Bash' && tool_input.command?.includes('rm -rf')) {
      return {
        decision: 'deny',
        reason: 'Destructive command blocked by hook',
      };
    }
  }

  // Allow by default
  return { decision: 'allow' };
}
```

#### Hook Input Types

```typescript
// Provided by @lherron/agent-spaces/hooks

export type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PreUserMessage'
  | 'PostUserMessage'
  | 'Notification'
  | 'Stop';

export interface HookInput {
  event: HookEvent;
  payload: HookPayload;
  session_id: string;
  timestamp: string;
}

export interface PreToolUsePayload {
  tool_name: string;
  tool_input: Record<string, unknown>;
}

export interface PostToolUsePayload {
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_output: string;
  error?: string;
}

export type HookPayload =
  | PreToolUsePayload
  | PostToolUsePayload
  | Record<string, unknown>;
```

#### Hook Output Types

```typescript
export interface HookOutput {
  // For permission hooks (PreToolUse)
  decision?: 'allow' | 'deny';
  reason?: string;

  // For modification hooks
  modified_input?: Record<string, unknown>;

  // For notification/logging hooks
  continue?: boolean;
}
```

#### Catalog Storage Format

```
~/.asp/catalog/hooks/<hook-id>/
├── hook.ts           # TypeScript source
└── meta.json         # Hook metadata
```

```json
// meta.json
{
  "hookId": "pre-tool-check",
  "name": "pre-tool-check",
  "events": ["PreToolUse"],
  "description": "Validates tool usage before execution",
  "timeout": 30000,
  "contentHash": "sha256:abc123...",
  "createdAt": 1703123456789,
  "updatedAt": 1703123456789
}
```

### Tool Authoring Format

Tools are authored in TypeScript and define callable functions that extend Claude's capabilities.

> **Note**: Tool execution differs between runtimes. See [Deferred: MCP Server Generation](#deferred-mcp-server-generation) for details on this complexity.

#### Tool Source Structure

```typescript
// tools/src/generate-image.ts

import type { ToolDefinition, ToolContext } from '@lherron/agent-spaces/tools';

/**
 * Tool metadata (extracted during build)
 * @tool
 * @name generate-image
 * @description Generate images using AI models
 */
export const definition: ToolDefinition = {
  name: 'generate-image',
  description: 'Generate images using AI image generation models',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'Text description of the image to generate',
      },
      model: {
        type: 'string',
        enum: ['flux', 'gemini', 'seedream'],
        default: 'gemini',
        description: 'Image generation model to use',
      },
      aspectRatio: {
        type: 'string',
        enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        default: '1:1',
        description: 'Aspect ratio for the generated image',
      },
    },
    required: ['prompt'],
  },
};

export default async function execute(
  input: {
    prompt: string;
    model?: 'flux' | 'gemini' | 'seedream';
    aspectRatio?: string;
  },
  context: ToolContext
): Promise<ToolResult> {
  const { prompt, model = 'gemini', aspectRatio = '1:1' } = input;

  // Tool implementation
  const result = await generateImage({ prompt, model, aspectRatio });

  return {
    success: true,
    content: [
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: result.base64 },
      },
    ],
  };
}
```

#### Tool Types

```typescript
// Provided by @lherron/agent-spaces/tools

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JSONSchema;
}

export interface ToolContext {
  spaceRoot: string;
  workingDir: string;
  sessionId: string;
  // Runtime-specific context provided by the backend
}

export interface ToolResult {
  success: boolean;
  content?: ToolContent[];
  error?: string;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; source: ImageSource }
  | { type: 'file'; path: string; mimeType?: string };
```

#### Catalog Storage Format

```
~/.asp/catalog/tools/<tool-id>/
├── tool.ts           # TypeScript source
└── meta.json         # Tool metadata
```

```json
// meta.json
{
  "toolId": "generate-image",
  "name": "generate-image",
  "description": "Generate images using AI models",
  "schema": { /* inputSchema from definition */ },
  "contentHash": "sha256:def456...",
  "createdAt": 1703123456789,
  "updatedAt": 1703123456789
}
```

### Command Authoring Format

Commands are slash commands (e.g., `/commit`, `/review`) that users can invoke directly. They are authored as markdown files with YAML frontmatter.

#### Command Source Structure

```markdown
<!-- commands/commit.md -->
---
name: commit
description: Create a git commit with AI-generated message
allowed_tools:
  - Bash
  - Read
  - Glob
---

# Commit Command

Create a git commit for the current changes.

## Instructions

1. Run `git status` to see what files have changed
2. Run `git diff --staged` to see staged changes (if any)
3. If nothing is staged, ask the user which files to stage
4. Analyze the changes and generate a descriptive commit message
5. Create the commit with the generated message
6. Show the user the commit hash and message

## Commit Message Format

Use conventional commit format:
- `feat:` for new features
- `fix:` for bug fixes
- `docs:` for documentation
- `refactor:` for refactoring
- `test:` for tests
- `chore:` for maintenance
```

#### Command Metadata Schema

```yaml
# Required fields
name: string          # Command name (without leading /)
description: string   # Short description shown in help

# Optional fields
allowed_tools:        # Tools this command can use
  - Bash
  - Read
  - Write
  - Edit
  - Glob
  - Grep
agents:               # Subagents this command can spawn
  - code-reviewer
```

#### Catalog Storage Format

```
~/.asp/catalog/commands/<command-id>/
├── COMMAND.md        # Markdown source with frontmatter
└── meta.json         # Command metadata (derived from frontmatter)
```

#### Space.json with Commands

```json
{
  "version": 1,
  "name": "coding",
  "description": "Code review and development workflows",

  "refs": [
    { "catalog": "skill:code-review" },
    { "catalog": "command:commit" },
    { "catalog": "command:review-pr" },
    { "catalog": "hook:pre-commit-lint" }
  ],

  "local": {
    "skills": [],
    "hooks": [],
    "tools": [],
    "commands": [
      {
        "name": "deploy",
        "path": "commands/deploy.md",
        "description": "Project-specific deployment command"
      }
    ]
  }
}
```

### Skill Authoring Format

Skills are markdown files with optional YAML frontmatter containing domain knowledge, instructions, and context for Claude.

#### Skill Source Structure

```markdown
<!-- skills/code-review/SKILL.md -->
---
name: code-review
description: Guidelines for reviewing code changes
license: MIT
metadata:
  domain: software-engineering
  expertise: intermediate
allowed_tools:
  - Read
  - Glob
  - Grep
---

# Code Review Skill

You are an expert code reviewer. When reviewing code, follow these guidelines...

## Review Checklist

1. **Correctness**: Does the code do what it's supposed to do?
2. **Security**: Are there any security vulnerabilities?
3. **Performance**: Are there any obvious performance issues?
4. **Readability**: Is the code easy to understand?
5. **Testing**: Are there adequate tests?

## Common Issues to Flag

- Hardcoded credentials or secrets
- SQL injection vulnerabilities
- Missing error handling
- Unbounded loops or recursion
- Memory leaks
```

#### Skill Resources

Skills can include supporting files (images, data, examples) in the same directory:

```
skills/code-review/
├── SKILL.md              # Main skill file
├── examples/
│   ├── good-review.md    # Example of a good review
│   └── bad-review.md     # Example of what to avoid
└── checklists/
    └── security.md       # Security-specific checklist
```

Resources are referenced in the skill markdown using relative paths.

## Core Library API

### @lherron/agent-spaces

```typescript
// Persistence interface (implemented by consumers)
export interface SpacePersistence {
  load(spaceId: string): Promise<SpaceConfig | undefined>;
  save(spaceId: string, config: SpaceConfig): Promise<void>;
  list(): Promise<SpaceConfig[]>;
  watch?(callback: (spaceId: string, config: SpaceConfig) => void): () => void;
}

// Space management
export class SpaceStore {
  constructor(options: {
    name: string;
    rootDir: string;
    catalog: Catalog;
  });

  readonly name: string;
  readonly rootDir: string;

  // Catalog references (the primary way to populate a space)
  use(catalogRef: string): Promise<void>;           // asp use skill:code-review
  use(catalogRefs: string[]): Promise<void>;        // asp use skill:foo skill:bar
  drop(catalogRef: string): Promise<boolean>;       // asp drop skill:code-review
  listRefs(): CatalogRef[];                         // All catalog references

  // Local code (space-specific, not in catalog)
  addLocalSkill(input: SkillInput): Promise<LocalSkillCode>;
  addLocalHook(input: HookInput): Promise<LocalHookCode>;
  addLocalTool(input: ToolInput): Promise<LocalToolCode>;
  removeLocal(name: string): boolean;
  listLocal(): LocalCode[];

  // Resolved view (refs + local merged)
  resolve(): ResolvedSpace;

  // Persistence
  load(): Promise<void>;
  save(): Promise<void>;
}

export interface CatalogRef {
  catalog: string;   // e.g., "skill:code-review", "hook:pre-commit"
}

export interface ResolvedSpace {
  name: string;
  skills: SpaceSkillCode[];     // Resolved from catalog + local
  hooks: SpaceHookCode[];
  tools: SpaceToolCode[];
  commands: SpaceCommandCode[]; // Slash commands
}

// Catalog management (global library)
export class Catalog {
  constructor(options: { rootDir: string });

  skills: SkillCatalogStore;
  hooks: HookCatalogStore;
  tools: ToolCatalogStore;
  commands: CommandCatalogStore;

  // Import from space to catalog
  promote(spaceStore: SpaceStore, codeId: string): Promise<string>;

  // Export from catalog to space
  inject(spaceStore: SpaceStore, catalogId: string): Promise<string>;
}

// Individual catalog stores
export class SkillCatalogStore {
  constructor(rootDir: string);

  readMarkdown(skillId: string): Promise<string>;
  writeMarkdown(skillId: string, markdown: string): Promise<string>; // returns contentHash
  writeResource(skillId: string, resourcePath: string, content: Buffer): Promise<SpaceSkillResource>;
  listResources(skillId: string): Promise<SpaceSkillResource[]>;
  hasSkill(skillId: string): Promise<boolean>;
  copyToDir(skillId: string, destDir: string): Promise<void>;
  syncFromDir(skillId: string, sourceDir: string): Promise<SpaceSkillResource[]>;
  listSkills(): Promise<string[]>;
}

export class HookCatalogStore {
  constructor(rootDir: string);

  readHook(hookId: string): Promise<{ typescript: string; meta: HookCatalogMeta }>;
  hasHook(hookId: string): Promise<boolean>;
  writeHook(input: HookWriteInput): Promise<HookCatalogMeta>;
  listHooks(): Promise<string[]>;
}

export class ToolCatalogStore {
  constructor(rootDir: string);

  readTool(toolId: string): Promise<{ typescript: string; meta: ToolCatalogMeta }>;
  hasTool(toolId: string): Promise<boolean>;
  writeTool(input: ToolWriteInput): Promise<ToolCatalogMeta>;
  listTools(): Promise<string[]>;
}

export class CommandCatalogStore {
  constructor(rootDir: string);

  readCommand(commandId: string): Promise<{ markdown: string; meta: CommandCatalogMeta }>;
  hasCommand(commandId: string): Promise<boolean>;
  writeCommand(input: CommandWriteInput): Promise<CommandCatalogMeta>;
  listCommands(): Promise<string[]>;
}

// Materialization (supports merging multiple spaces)
export class Materializer {
  constructor(options: {
    catalog?: Catalog;
  });

  // Build: transpile TS, generate plugin files
  build(spaceStore: SpaceStore, options?: {
    outputDir?: string;
  }): Promise<BuildManifest>;

  // Resolve: preview what merge would produce (without writing)
  resolve(spaces: SpaceStore[]): ResolvedMerge;

  // Materialize single or multiple spaces for Claude Code plugin
  materialize(spaces: SpaceStore | SpaceStore[], options: {
    outputDir: string;
    format: 'plugin' | 'standalone';
    clean?: boolean;
  }): Promise<MaterializeManifest>;

  // Dematerialize: sync filesystem changes back to store
  dematerialize(spaceStore: SpaceStore, options: {
    inputDir: string;
    deleteMissing?: boolean;
    actor?: string;
  }): Promise<DematerializeResult>;
}

// Result of resolving/merging multiple spaces
export interface ResolvedMerge {
  // Merged items with source tracking
  skills: Array<{ source: string; item: SpaceSkillCode }>;
  hooks: Array<{ source: string; item: SpaceHookCode }>;
  tools: Array<{ source: string; item: SpaceToolCode }>;
  commands: Array<{ source: string; item: SpaceCommandCode }>;

  // Conflict information
  conflicts: Array<{
    kind: 'skill' | 'hook' | 'tool' | 'command';
    name: string;
    sources: string[];  // Which spaces had this item
    winner: string;     // Which space won (rightmost)
  }>;

  // Final merged counts
  summary: {
    totalSkills: number;
    totalHooks: number;
    totalTools: number;
    totalCommands: number;
    conflictCount: number;
  };
}

// Integrity checking
export class IntegrityChecker {
  constructor(catalog: Catalog);

  checkSpace(spaceStore: SpaceStore): Promise<IntegrityResult>;
  checkCatalog(): Promise<IntegrityResult>;
}

// Archive format
export async function packSpace(spaceDir: string, outputPath: string): Promise<void>;
export async function unpackSpace(archivePath: string, outputDir: string): Promise<void>;

// Parsers
export function parseSkillFrontmatter(markdown: string): ParsedSkillFrontmatter;
export function validateTypeScript(source: string): ValidationResult;
```

## CLI Reference

### `asp` Command Reference

```bash
# ─────────────────────────────────────────────────────────────────────
# SPACE MANAGEMENT
# ─────────────────────────────────────────────────────────────────────

# Initialize a new space
asp init <space-name>                      # Create in ~/.asp/spaces/<name>/
asp init <space-name> --dir ./local        # Create in local directory

# Add catalog items to current space
asp use <catalog-item>...                  # Add items from catalog
asp use skill:code-review skill:testing    # Add multiple skills
asp use hook:pre-commit                    # Add a hook

# Remove items from current space
asp drop <item-name>                       # Remove from space (not catalog)
asp drop skill:code-review

# List space contents
asp list                                   # All code in current space
asp list skills                            # Only skills
asp list hooks                             # Only hooks
asp list tools                             # Only tools
asp list commands                          # Only commands
asp list --json                            # JSON output

# List available spaces
asp spaces                                 # Show all spaces
asp spaces --json

# ─────────────────────────────────────────────────────────────────────
# CATALOG MANAGEMENT (Global Library)
# ─────────────────────────────────────────────────────────────────────

# List catalog contents
asp catalog list                           # All items
asp catalog list skills                    # Only skills
asp catalog list --json

# Add to catalog (create new items)
asp catalog add skill <name> [--file SKILL.md]
asp catalog add hook <name> --events "PreToolUse" [--file hook.ts]
asp catalog add tool <name> --schema schema.json [--file tool.ts]
asp catalog add command <name> [--file command.md]

# Interactive add (opens editor)
asp catalog add skill <name> --edit
asp catalog add command <name> --edit

# Remove from catalog
asp catalog remove <item-name>

# Import/export archives
asp catalog pack <items...> --output lib.aspk
asp catalog import <archive.aspk>

# ─────────────────────────────────────────────────────────────────────
# RUN (Compose & Execute)
# ─────────────────────────────────────────────────────────────────────

# Run with single space
asp run <space-name>
asp run coding

# Run with multiple spaces (composed/merged)
asp run <space1>,<space2>,...
asp run dnd,imagegen,animestyles

# Run with prompt
asp run coding "Review the auth module"
asp run dnd,imagegen "Draw my character Kira"

# Additional options
asp run coding --resume                    # Resume last session
asp run coding --debug                     # Verbose output
asp run coding -p "prompt" --print         # Non-interactive mode

# Spaces can be names or paths
asp run coding                             # ~/.asp/spaces/coding/
asp run ./my-local-space                   # Local directory
asp run /path/to/space                     # Absolute path

# ─────────────────────────────────────────────────────────────────────
# BUILD & MATERIALIZE
# ─────────────────────────────────────────────────────────────────────

# Build space (transpile TS hooks/tools)
asp build <space-name>
asp build coding --watch                   # Watch mode

# Preview what would be materialized
asp resolve <space1>,<space2>,...          # Show merged result
asp resolve dnd,imagegen --json

# Materialize without running
asp materialize <spaces> --output ./merged

# ─────────────────────────────────────────────────────────────────────
# PACK/UNPACK ARCHIVES
# ─────────────────────────────────────────────────────────────────────

# Pack a space
asp pack <space-name> [--output space.aspk]

# Unpack archive to new space
asp unpack <archive.aspk> [--name new-space-name]

# ─────────────────────────────────────────────────────────────────────
# CONFIGURATION
# ─────────────────────────────────────────────────────────────────────

asp config set catalog.dir ~/.asp/catalog
asp config get catalog.dir
asp config list
```

### Space Resolution

Spaces are resolved in this order:
1. **Named spaces**: `~/.asp/spaces/<name>/`
2. **Local paths**: `./path/to/space/`
3. **Absolute paths**: `/path/to/space/`

```bash
asp run coding              # → ~/.asp/spaces/coding/
asp run ./my-space          # → ./my-space/
asp run /tmp/test-space     # → /tmp/test-space/
```

### `asp run` Implementation

```bash
# asp run dnd,imagegen,animestyles internally:

# 1. Resolve each space
#    dnd        → ~/.asp/spaces/dnd/
#    imagegen   → ~/.asp/spaces/imagegen/
#    animestyles → ~/.asp/spaces/animestyles/

# 2. Build each space (transpile TS if needed)
#    asp build dnd
#    asp build imagegen
#    asp build animestyles

# 3. Merge into temporary directory
#    /tmp/asp-merged-<uuid>/
#    ├── .claude-plugin/plugin.json  (merged)
#    ├── skills/                      (all skills from all spaces)
#    ├── hooks/hooks.json             (merged hook configs)
#    └── .mcp.json                    (merged MCP configs)

# 4. Run claude
#    claude --plugin-dir /tmp/asp-merged-<uuid>
```

### Merge Semantics

When composing multiple spaces, items are merged left-to-right:

| Scenario | Behavior |
|----------|----------|
| Same skill name in multiple spaces | Last space wins (rightmost) |
| Same hook event in multiple spaces | All hooks run (merged into array) |
| Same tool name in multiple spaces | Last space wins (rightmost) |
| Same command name in multiple spaces | Last space wins (rightmost) |
| Conflicting settings | Last space wins |

```bash
asp run base,overlay,local
#        ↑     ↑      ↑
#        │     │      └── highest precedence (wins conflicts)
#        │     └── middle precedence
#        └── lowest precedence
```

## Archive Format

### `.aspk` Structure

```
space.aspk (tar.gz)
├── .claude-plugin/
│   └── plugin.json
├── skills/
│   └── ...
├── commands/
│   └── *.md
├── hooks/
│   ├── hooks.json
│   └── src/
│       └── *.ts
├── tools/
│   └── src/
│       └── *.ts
├── .asp/
│   └── space.json
└── META/
    ├── version
    ├── created_at
    ├── created_by
    └── checksum.sha256
```

## Control-Plane Integration

### Current vs Future Architecture

**Current**: Bindings embed code directly in SpaceConfig

```
Binding {
  gatewayId: "discord-main"
  conversation: { channelId: "123" }
  spaceId: "my-space"
}

SpaceConfig {
  spaceId: "my-space"
  rootDir: "/path/to/project"
  code: {
    skills: [...embedded...],
    hooks: [...embedded...],
    tools: [...embedded...]
  }
}
```

**Future**: Bindings reference composable spaces from catalog

```
Binding {
  gatewayId: "discord-main"
  conversation: { channelId: "123" }
  spaces: ["coding", "project-specific"]    # ← List of space names
  rootDir: "/path/to/project"               # ← Working directory
}

# Spaces live in catalog, not embedded in binding
~/.asp/spaces/coding/
~/.asp/spaces/project-specific/
```

### New Binding Model

```typescript
interface Binding {
  bindingId: string;
  gatewayId: GatewayId;
  conversation: ConversationRef;

  // NEW: Reference spaces by name (composed at runtime)
  spaces: string[];           // e.g., ["coding", "dnd", "imagegen"]

  // Working directory for the session
  rootDir: string;

  // Session backend configuration
  sessionBackend?: SessionBackendConfig;

  createdAt: number;
}
```

### Run Lifecycle with Spaces

```
User sends message in Discord channel
              │
              ▼
┌─────────────────────────────────────┐
│         Control Plane               │
│                                     │
│  1. Resolve binding for channel     │
│     → spaces: ["coding", "dnd"]     │
│     → rootDir: "/path/to/project"   │
│                                     │
│  2. Load SpaceStores from catalog   │
│     → coding = SpaceStore.load()    │
│     → dnd = SpaceStore.load()       │
│                                     │
│  3. Materialize merged spaces       │
│     → Materializer.materialize(     │
│         [coding, dnd],              │
│         { outputDir: tempDir }      │
│       )                             │
│                                     │
│  4. Start session with plugin dir   │
│     → claude --plugin-dir tempDir   │
│       --add-dir rootDir             │
└─────────────────────────────────────┘
```

### Updated SpaceRegistry

```typescript
// packages/control-plane/src/registry.ts

interface Binding {
  bindingId: string;
  gatewayId: GatewayId;
  conversation: ConversationRef;
  spaces: string[];              // NEW: composable space references
  rootDir: string;
  sessionBackend?: SessionBackendConfig;
  createdAt: number;
}

export class SpaceRegistry {
  // Bindings now reference space names, not embed code
  upsertBinding(binding: Binding): Binding;

  // Spaces are managed via agent-spaces Catalog
  // No more spaces.json with embedded code
}
```

### CLI Updates

```bash
# Bind a channel to composed spaces
rex bind discord <guildId> <channelId> \
  --spaces coding,project-tools \
  --root /path/to/project \
  --gateway discord-main

# List bindings (shows space composition)
rex bind list
# Output:
# discord-main | #general | spaces: [coding, dnd] | /home/user/projects/game
# discord-main | #dev     | spaces: [coding]      | /home/user/projects/app
```

### Initialization

```typescript
// packages/control-plane/src/index.ts
import { Catalog, SpaceStore, Materializer } from '@lherron/agent-spaces';

export class ControlPlaneServer {
  private catalog: Catalog;
  private materializer: Materializer;

  async init() {
    // 1. Load registry (bindings only, no embedded code)
    this.registry = await SpaceRegistry.load(this.stateDir);

    // 2. Initialize catalog (shared with asp CLI)
    this.catalog = new Catalog({
      rootDir: process.env.ASP_CATALOG_DIR || path.join(homedir(), '.asp', 'catalog'),
    });

    // 3. Initialize materializer
    this.materializer = new Materializer({ catalog: this.catalog });
  }

  async startRun(binding: Binding, input: NormalizedInput) {
    // 1. Load referenced spaces
    const spaces = await Promise.all(
      binding.spaces.map(name => this.loadSpace(name))
    );

    // 2. Materialize merged spaces to temp directory
    const tempDir = path.join(os.tmpdir(), `rex-${randomUUID()}`);
    await this.materializer.materialize(spaces, {
      outputDir: tempDir,
      format: 'plugin',
    });

    // 3. Start session backend with plugin dir
    const session = await this.sessionBackend.start({
      pluginDir: tempDir,
      rootDir: binding.rootDir,
      // ...
    });
  }

  private async loadSpace(name: string): Promise<SpaceStore> {
    const spacesDir = process.env.ASP_SPACES_DIR || path.join(homedir(), '.asp', 'spaces');
    const store = new SpaceStore({
      name,
      rootDir: path.join(spacesDir, name),
      catalog: this.catalog,
    });
    await store.load();
    return store;
  }
}

### What Stays in Control-Plane

| Component | Reason |
|-----------|--------|
| `SpaceRegistry` | **Simplified**: Only bindings.json (no more spaces.json with embedded code) |
| `InjectionRegistry` | Runtime injection for runs/sessions |
| `RuntimePatchStore` | Temporary prompt patches |
| `RunManager` | Rex run lifecycle |
| `PermissionManager` | Rex permission workflow |
| `EventHub` | Rex session event streaming |
| `HookEventBus` | Rex hook ingestion |
| `GatewayServer` | Rex gateway WebSocket protocol |
| All HTTP routers | Rex API surface |

### What Moves to agent-spaces

| Component | Reason |
|-----------|--------|
| `SkillCatalogStore` | Reusable by asp CLI, control-plane, other agents |
| `HookCatalogStore` | Reusable by asp CLI, control-plane, other agents |
| `ToolCatalogStore` | Reusable by asp CLI, control-plane, other agents |
| `SpaceStore` | Space = selection from catalog (new model) |
| `Materializer` | Plugin generation with merge support |
| `IntegrityChecker` | Validation, not Rex-specific |
| Frontmatter parser | Pure utility |
| Archive pack/unpack | Distribution, not Rex-specific |
| Atomic FS utilities | Pure utility |

### Shared State

Control-plane and asp CLI share the same catalog and spaces directories:

```
~/.asp/
├── catalog/              # Shared catalog (skills, hooks, tools)
│   ├── skills/
│   ├── hooks/
│   └── tools/
└── spaces/               # Shared space definitions
    ├── coding/
    ├── dnd/
    ├── imagegen/
    └── ...

# Control-plane bindings (Rex-specific)
~/.rex/state/
└── bindings.json         # Maps channels → space compositions
```

This means:
- Create a space with `asp init coding` → available to both asp and Rex
- Bind a channel with `rex bind ... --spaces coding,dnd` → Rex uses same spaces
- Update a skill in catalog → both asp and Rex see the change

## Comparison: Plugins vs Spaces

### Feature Matrix

| Feature | Plugins | Spaces |
|---------|---------|--------|
| Skills | `skills/{name}/SKILL.md` | Same (materialized from catalog) |
| Commands | `commands/*.md` | First-class catalog support |
| Hooks | `hooks/hooks.json` → scripts | TypeScript source + build |
| Tools | `.mcp.json` (MCP servers) | TypeScript source (deferred for MVP) |
| Agents | `agents/*.md` | Passthrough (deferred) |
| LSP | `.lsp.json` | Passthrough (deferred) |
| Catalog | No | Yes - global library |
| **Composition** | No | Yes - merge multiple at runtime |
| Archives | Marketplaces | `.aspk` files |
| Cross-project sync | Manual | Catalog references |
| Integrity checking | No | Yes |

### Unique Space Capabilities

1. **Catalog/Library System**
   - Global library at `~/.asp/catalog/`
   - Spaces reference catalog items (not copy)
   - Update catalog → all spaces see changes
   - Optional local overrides per space

2. **Runtime Composition**
   - Merge multiple spaces at runtime
   - `asp run dnd,imagegen,animestyles`
   - Layer expertise domains for cross-cutting tasks
   - Conflict resolution (last space wins)

3. **TypeScript Authoring**
   - Write hooks in TypeScript
   - Write tools in TypeScript
   - Build step transpiles to JS
   - Type checking and validation

4. **Archive Distribution**
   - Pack spaces to `.aspk` files
   - Share without marketplace infrastructure
   - Import into catalog or as new space

5. **Integrity Management**
   - Content hashing for change detection
   - Dangling reference detection
   - Validation on load/save

## MVP Scope

### Included in MVP

| Feature | Status |
|---------|--------|
| Catalog stores (skills, hooks, tools, commands) | ✅ MVP |
| SpaceStore with refs + local model | ✅ MVP |
| Materializer (single + multi-space merge) | ✅ MVP |
| Plugin format output (`.claude-plugin/`) | ✅ MVP |
| TypeScript transpilation for hooks | ✅ MVP |
| Archive pack/unpack (`.aspk`) | ✅ MVP |
| CLI: `asp init/use/drop/list/build/run` | ✅ MVP |
| CLI: `asp catalog add/list/remove` | ✅ MVP |
| CLI: `asp pack/unpack` | ✅ MVP |

### Deferred Post-MVP

| Feature | Reason |
|---------|--------|
| MCP server generation for tools | Runtime-specific complexity |
| Agents passthrough | Lower priority |
| LSP configuration | Lower priority |
| Watch mode (`--watch`) | Dev convenience |
| Full integrity checking | Can validate manually |
| `asp config` | Use env vars for now |
| Dematerialize | Advanced workflow |

## Implementation Plan

> **Note**: This is a **greenfield implementation**. The existing `SpaceConfig.code` model in control-plane will not be migrated—control-plane will be updated to consume the new agent-spaces package after it is complete.

### Phase 1: Create agent-spaces Package

1. Create `packages/agent-spaces/`
2. Implement catalog stores (skill, hook, tool, command)
3. Implement SpaceStore with refs + local model
4. Implement Materializer with plugin format output
5. Implement archive pack/unpack
6. TypeScript transpiler for hooks
7. Export public API

### Phase 2: Create asp-cli

1. Create `packages/asp-cli/`
2. Implement CLI commands (`init`, `use`, `drop`, `list`, `build`, `run`)
3. Implement catalog commands (`catalog add/list/remove`)
4. Implement archive commands (`pack`, `unpack`)
5. Shell out to `claude --plugin-dir` for run

### Phase 3: Update control-plane

1. Add dependency on `@lherron/agent-spaces`
2. Update Binding model to use `spaces: string[]`
3. Update session backends to use Materializer
4. Remove legacy `SpaceConfig.code` embedded model

### Phase 4: Testing

1. Unit tests for catalog stores
2. Unit tests for SpaceStore
3. Integration tests for Materializer
4. E2E tests for asp CLI (mock claude invocation)
5. E2E test for multi-space composition

## Deferred for Future Phases

### Deferred: MCP Server Generation

Tool execution differs significantly between runtimes:

| Runtime | Tool Execution Model |
|---------|---------------------|
| **Claude Code** | MCP servers via stdio or HTTP/SSE |
| **pi-coding-agent** | In-process custom tools via `CustomToolFactory` |
| **agent-sdk** | Tool callbacks via SDK API |

**Challenges:**
1. **No unified interface**: Each runtime has different tool APIs
2. **Context differences**: MCP tools receive limited context vs in-process tools
3. **Async patterns**: MCP uses JSON-RPC, pi uses async generators, agent-sdk uses callbacks
4. **Resource access**: In-process tools have direct filesystem access; MCP tools are sandboxed

**MVP Approach**:
- Tools are stored in catalog with TypeScript source and schema
- Tool metadata is materialized for reference
- Actual tool execution is **runtime-specific** and not handled by agent-spaces
- Control-plane will continue to use existing tool execution patterns

**Future Work**:
- Design a unified tool interface that can target multiple runtimes
- Implement MCP server generator for Claude Code
- Implement tool wrapper generator for pi-coding-agent

### Deferred: Agents Passthrough

Subagents (`agents/*.md`) will be passed through to the materialized output but are not first-class catalog items in MVP.

### Deferred: LSP Configuration

LSP server configuration (`.lsp.json`) will be passed through but is not managed by spaces.

### Deferred: Watch Mode

`asp build --watch` for development iteration. MVP uses explicit build.

### Deferred: Integrity Checking

Full integrity checking (dangling refs, content hash validation) is post-MVP.

### Deferred: `asp config`

Configuration management (`asp config set/get/list`) is post-MVP.

### Deferred: Dematerialize

Reverse sync from materialized directory back to space store is post-MVP.

## Open Questions

1. **Catalog versioning**: Should catalog items support multiple versions? Options:
   - Simple: always latest, update in place
   - Versioned: `skill:code-review@1.2.0`, spaces pin versions
   - Recommended: Start simple, add versioning later if needed

2. **Conflict resolution UI**: When merging spaces with conflicts, should `asp resolve` show interactive conflict resolution or just report?

3. **Temp directory cleanup**: How long to keep materialized temp directories? Options:
   - Delete after claude exits
   - Keep for N hours (for debugging)
   - Manual cleanup with `asp clean`

4. **Hook stdin format**: Need to match Claude Code's hook stdin JSON format for compatibility.

5. **Space inheritance**: Should spaces be able to extend other spaces? e.g., `"extends": "base-coding"`. Or is composition (`asp run base,specific`) sufficient?

## Resolved Questions

- **Settings merge**: `asp run` uses `--plugin-dir` exclusively. No settings merge needed.
- **Hooks transpilation**: Build at `asp build` time. Watch mode for development.
- **Selection mechanism**: Spaces ARE the selection. Multiple spaces = composition via `asp run a,b,c`.
- **Tool execution model**: Deferred—each runtime handles tool execution differently. See [Deferred: MCP Server Generation](#deferred-mcp-server-generation).
- **Migration**: None needed—this is a greenfield implementation. Control-plane will be updated to use agent-spaces after it's complete.

# @lherron/agent-spaces

Core library for managing agent spaces - composable expertise modules for Claude Code and other coding agents.

## Overview

Agent spaces are modular packages of skills, hooks, tools, and commands that can be composed together to customize agent behavior. This library provides the building blocks for:

- **Catalog** - Stores and retrieves skills, hooks, tools, and commands
- **Space Store** - Manages named spaces composed of catalog items
- **Materializer** - Generates Claude Code configuration from spaces
- **Archive** - Pack and unpack spaces for sharing

## Installation

```bash
npm install @lherron/agent-spaces
```

## API

### Catalog

```typescript
import { Catalog } from '@lherron/agent-spaces';

const catalog = new Catalog({ rootDir: '~/.asp' });
await catalog.init();

// List all skills
const skills = catalog.skills.list();

// Read a skill
const skill = catalog.skills.read('coding-assistant');

// Write a skill
await catalog.skills.write('my-skill', {
  content: '# My Skill\n...',
});
```

### Space Store

```typescript
import { SpaceStore } from '@lherron/agent-spaces';

const store = new SpaceStore({ rootDir: '~/.asp/spaces' });
await store.init();

// Create a space
await store.write('my-space', {
  skills: ['coding-assistant'],
  hooks: ['format-on-save'],
  tools: [],
  commands: [],
});

// List spaces
const spaces = store.list();
```

### Materializer

```typescript
import { Materializer } from '@lherron/agent-spaces';

const materializer = new Materializer({
  catalogRoot: '~/.asp',
  spacesRoot: '~/.asp/spaces',
  outputRoot: '/tmp/claude-session',
});

// Materialize one or more spaces
const result = await materializer.materialize(['coding', 'debugging']);
// result.configPath -> path to generated .mcp.json
// result.hooksPath -> path to generated hooks directory
```

### Archive

```typescript
import { packSpace, unpackSpace } from '@lherron/agent-spaces';

// Create a portable archive
await packSpace('/path/to/space', '/path/to/output.asp');

// Extract an archive
const result = await unpackSpace('/path/to/archive.asp', '/path/to/destination');
```

## Parsers

Utilities for parsing skill and hook files:

```typescript
import {
  parseSkillFrontmatter,
  extractJSDocMetadata,
  transpileTypeScript
} from '@lherron/agent-spaces';

// Parse markdown with YAML frontmatter
const parsed = parseSkillFrontmatter(markdownContent);

// Extract hook metadata from JSDoc
const meta = extractJSDocMetadata(hookSource);

// Transpile TypeScript hooks to JS
const result = await transpileTypeScript(tsSource, { format: 'esm' });
```

## File Structure

```
~/.asp/
├── catalog/
│   ├── skills/       # Markdown skill definitions
│   ├── hooks/        # TypeScript hook implementations
│   ├── tools/        # MCP tool configurations
│   └── commands/     # Custom slash commands
└── spaces/
    ├── coding/       # Space directory
    │   └── space.json
    └── debugging/
        └── space.json
```

## License

MIT

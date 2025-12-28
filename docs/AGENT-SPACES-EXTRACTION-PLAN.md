# Agent Spaces Monorepo Extraction Plan

This document outlines the plan for extracting the agent-spaces ecosystem from the rex monorepo into a dedicated standalone monorepo.

## Executive Summary

The agent-spaces ecosystem is **already cleanly separated** from rex core infrastructure. None of the agent-spaces packages depend on `@lherron/shared` or `@lherron/protocol`. This makes extraction straightforward.

---

## 1. Packages to Extract

| Package | npm Name | Purpose | Dependencies |
|---------|----------|---------|--------------|
| `agent-spaces` | `@lherron/agent-spaces` | Core library - catalog, spaces, materializer | esbuild, gray-matter, zod |
| `spaces-shared` | `@lherron/spaces-shared` | Pure TypeScript type definitions | none (only @types/node dev) |
| `spaces-api` | `@lherron/spaces-api` | Express REST API server | agent-spaces, spaces-shared, express, ws, node-pty, mime-types |
| `spaces-ui` | `@rex/spaces-ui` (private) | React/Vite frontend | spaces-shared, React 19, Radix UI, CodeMirror, xterm |
| `asp-cli` | `@lherron/asp-cli` | CLI tool (`asp` command) | agent-spaces, commander, chalk, ora |

**Total: 5 packages**

---

## 2. Dependency Graph

```
                    ┌─────────────────┐
                    │  spaces-shared  │ ◄── Pure types, zero deps
                    │   (foundation)  │
                    └────────┬────────┘
                             │
              ┌──────────────┼──────────────┐
              │              │              │
              ▼              │              ▼
    ┌─────────────────┐      │    ┌─────────────────┐
    │  agent-spaces   │ ◄────┘    │   spaces-ui     │
    │  (core library) │           │  (React app)    │
    └────────┬────────┘           └────────┬────────┘
             │                             │
    ┌────────┴────────┐                    │
    │                 │                    │
    ▼                 ▼                    ▼
┌─────────┐    ┌─────────────┐      (HTTP/WebSocket)
│ asp-cli │    │ spaces-api  │◄────────────┘
│  (CLI)  │    │  (server)   │
└─────────┘    └─────────────┘
```

**Key insight:** No circular dependencies. Clean one-way flow.

---

## 3. What Stays in Rex

### 3.1 Control Plane Integration

The only integration point is `packages/control-plane/src/agent-spaces-integration.ts`:

```typescript
// Current imports from agent-spaces
import { Catalog, SpaceStore, Materializer, type MaterializeManifest } from '@lherron/agent-spaces';

// Current imports from shared (rex-specific)
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
```

**Action:** This file stays in rex. After extraction, control-plane will import `@lherron/agent-spaces` as an external npm dependency.

### 3.2 Admin UI References

`packages/admin-ui/` may have references to spaces functionality. Check `admin-router.ts` and related views.

**Action:** Review and update admin-ui to either:
- Remove spaces-related views (if migrating to spaces-ui), or
- Import from published `@lherron/spaces-shared` package

### 3.3 CLI References

`packages/cli/` has bind commands that reference agent-spaces concepts.

**Action:** Keep CLI in rex. It uses spaces by name/reference, not by importing agent-spaces types directly.

---

## 4. What to Create in New Monorepo

### 4.1 Root package.json

```json
{
  "name": "@lherron/agent-spaces-monorepo",
  "private": true,
  "workspaces": ["packages/*"],
  "scripts": {
    "build": "tsc --build",
    "dev": "tsc --build --watch",
    "lint": "biome check .",
    "lint:fix": "biome check . --write",
    "typecheck": "tsc --build --noEmit",
    "test": "npm run build && node --test tests/**/*.test.js",
    "start:api": "node packages/spaces-api/dist/src/server.js",
    "start:ui": "npm run dev --workspace=@rex/spaces-ui",
    "start": "concurrently \"npm run start:api\" \"npm run start:ui\""
  },
  "devDependencies": {
    "@biomejs/biome": "^1.9.0",
    "@types/node": "^22.10.2",
    "concurrently": "^9.2.1",
    "typescript": "^5.6.0"
  }
}
```

### 4.2 Root tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "composite": true,
    "incremental": true,
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "references": [
    { "path": "./packages/spaces-shared" },
    { "path": "./packages/agent-spaces" },
    { "path": "./packages/asp-cli" },
    { "path": "./packages/spaces-api" }
  ],
  "exclude": ["node_modules", "dist"]
}
```

Note: spaces-ui uses Vite with its own tsconfig.app.json, so it's not in the main references.

### 4.3 biome.json

```json
{
  "$schema": "https://biomejs.dev/schemas/1.9.0/schema.json",
  "organizeImports": { "enabled": true },
  "linter": {
    "enabled": true,
    "rules": { "recommended": true }
  },
  "formatter": {
    "enabled": true,
    "indentStyle": "tab",
    "lineWidth": 100,
    "indentWidth": 2
  },
  "javascript": {
    "formatter": {
      "quoteStyle": "single",
      "semicolons": "always"
    }
  },
  "files": {
    "ignore": ["node_modules", "dist", "*.tsbuildinfo"]
  }
}
```

### 4.4 Justfile

```just
# Agent Spaces Development Commands

set dotenv-load := true

# Default recipe
default:
    @just --list

# === Build & Development ===

# Build all packages
build:
    npm run build

# Watch mode
watch:
    npm run dev

# Lint code
lint:
    npm run lint

# Auto-fix lint issues
lint-fix:
    npm run lint:fix

# Type check only
typecheck:
    npm run typecheck

# Run tests
test:
    npm run test

# Clean build artifacts
clean:
    rm -rf packages/*/dist
    rm -f tsconfig.tsbuildinfo

# === Services ===

# Start spaces API server
start-api port="7421":
    SPACES_API_PORT={{port}} npm run start:api

# Start spaces UI dev server
start-ui port="5174":
    SPACES_UI_PORT={{port}} npm run start:ui

# Start both API and UI
start:
    npm run start

# === CLI ===

# Run asp CLI command
asp *args:
    node packages/asp-cli/dist/src/index.js {{args}}

# List catalog items
catalog-list:
    just asp catalog list

# List spaces
spaces:
    just asp spaces

# Initialize a new space
init-space name:
    just asp init {{name}}

# Build a space to output directory
build-space name output="./dist/space":
    just asp build {{name}} -o {{output}}

# === Catalog Management ===

# Add a skill to catalog
add-skill name path:
    just asp catalog add skill {{name}} {{path}}

# Add a hook to catalog
add-hook name path:
    just asp catalog add hook {{name}} {{path}}

# Add a tool to catalog
add-tool name path:
    just asp catalog add tool {{name}} {{path}}

# Remove catalog item
remove-item ref:
    just asp catalog remove {{ref}}

# === Environment ===

# Default directories
export ASP_ROOT_DIR := env_var_or_default("ASP_ROOT_DIR", "~/.asp")
export ASP_CATALOG_DIR := env_var_or_default("ASP_CATALOG_DIR", "~/.asp/catalog")
export ASP_SPACES_DIR := env_var_or_default("ASP_SPACES_DIR", "~/.asp/spaces")
export SPACES_API_PORT := env_var_or_default("SPACES_API_PORT", "7421")
export SPACES_UI_PORT := env_var_or_default("SPACES_UI_PORT", "5174")
```

### 4.5 .github/workflows/publish.yml

```yaml
name: Publish Packages

on:
  push:
    tags: ['v*']
  workflow_dispatch:
    inputs:
      package:
        description: 'Package to publish'
        required: true
        type: choice
        options:
          - all
          - agent-spaces
          - spaces-shared
          - spaces-api
          - asp-cli

permissions:
  id-token: write
  contents: read

jobs:
  publish-spaces-shared:
    if: github.event_name == 'push' || github.event.inputs.package == 'all' || github.event.inputs.package == 'spaces-shared'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          registry-url: 'https://registry.npmjs.org'
      - run: npm ci
      - run: npm run build
      - run: npm publish --workspace=@lherron/spaces-shared --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}

  publish-agent-spaces:
    needs: publish-spaces-shared
    if: github.event_name == 'push' || github.event.inputs.package == 'all' || github.event.inputs.package == 'agent-spaces'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          registry-url: 'https://registry.npmjs.org'
      - run: npm ci
      - run: npm run build
      - run: npm publish --workspace=@lherron/agent-spaces --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}

  publish-asp-cli:
    needs: publish-agent-spaces
    if: github.event_name == 'push' || github.event.inputs.package == 'all' || github.event.inputs.package == 'asp-cli'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          registry-url: 'https://registry.npmjs.org'
      - run: npm ci
      - run: npm run build
      - run: npm publish --workspace=@lherron/asp-cli --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}

  publish-spaces-api:
    needs: [publish-agent-spaces, publish-spaces-shared]
    if: github.event_name == 'push' || github.event.inputs.package == 'all' || github.event.inputs.package == 'spaces-api'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          registry-url: 'https://registry.npmjs.org'
      - run: npm ci
      - run: npm run build
      - run: npm publish --workspace=@lherron/spaces-api --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```

### 4.6 .gitignore

```gitignore
# Dependencies
node_modules/

# Build outputs
dist/
*.tsbuildinfo

# Environment
.env
.env.local
.env.*.local

# Logs
*.log
npm-debug.log*

# OS files
.DS_Store
Thumbs.db

# IDE
.idea/
.vscode/
*.swp
*.swo

# Temp
tmp/
temp/

# Test coverage
coverage/
```

### 4.7 .env.example

```bash
# Agent Spaces Configuration
ASP_ROOT_DIR=~/.asp
ASP_CATALOG_DIR=~/.asp/catalog
ASP_SPACES_DIR=~/.asp/spaces

# Spaces API
SPACES_API_PORT=7421
SPACES_API_HOST=127.0.0.1

# Spaces UI
SPACES_UI_PORT=5174
VITE_API_URL=http://127.0.0.1:7421
```

### 4.8 Directory Structure

```
agent-spaces/
├── .github/
│   └── workflows/
│       └── publish.yml
├── packages/
│   ├── spaces-shared/        # Pure types (copy as-is)
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── agent-spaces/         # Core library (copy as-is)
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── asp-cli/              # CLI tool (copy as-is)
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── spaces-api/           # API server (copy as-is)
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── spaces-ui/            # React app (copy as-is)
│       ├── src/
│       ├── public/
│       ├── package.json
│       ├── tsconfig.json
│       ├── tsconfig.app.json
│       ├── tsconfig.node.json
│       └── vite.config.ts
├── docs/
│   └── README.md
├── tests/
│   └── (test files)
├── .env.example
├── .gitignore
├── biome.json
├── Justfile
├── package.json
├── tsconfig.json
└── README.md
```

---

## 5. Handling @lherron/shared

### Current State

**agent-spaces has ZERO dependencies on @lherron/shared.**

The only place where shared and agent-spaces meet is in `control-plane/src/agent-spaces-integration.ts`:

```typescript
// From agent-spaces
import { Catalog, SpaceStore, Materializer, type MaterializeManifest } from '@lherron/agent-spaces';

// From shared (for ProjectConfig and logging)
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
```

### Recommendation

**Do NOT include @lherron/shared in the new monorepo.**

Reasons:
1. agent-spaces is intentionally standalone
2. shared contains rex-specific runtime types (sessions, runs, gateways, etc.)
3. The integration happens in control-plane, which stays in rex
4. This maintains clean separation of concerns

### If Types Are Needed

If agent-spaces ever needs types from shared (e.g., for better type safety at integration boundaries), consider:

1. **Option A (Recommended):** Keep as-is. Control-plane handles the bridging.

2. **Option B:** Define a minimal interface in `spaces-shared` that control-plane can implement:

```typescript
// In spaces-shared/src/integration.ts
export interface SpaceConsumer {
  projectId: string;
  agentSpaces?: string[];
}

// Control-plane maps ProjectConfig to SpaceConsumer
```

3. **Option C:** Publish a tiny `@lherron/agent-spaces-types` package that both repos can depend on for shared integration types.

---

## 6. Migration Steps

### Phase 1: Prepare (In Rex Monorepo)

1. **Audit dependencies**
   ```bash
   # Verify no unexpected dependencies
   cd packages/agent-spaces && npm ls
   cd packages/spaces-shared && npm ls
   cd packages/spaces-api && npm ls
   cd packages/spaces-ui && npm ls
   cd packages/asp-cli && npm ls
   ```

2. **Run tests**
   ```bash
   npm run test
   npm run typecheck
   ```

3. **Document current versions**
   - Record current version numbers in each package.json
   - Record any breaking changes since last publish

### Phase 2: Create New Repository

1. **Create new repo**
   ```bash
   mkdir agent-spaces && cd agent-spaces
   git init
   ```

2. **Create root config files**
   - package.json (as above)
   - tsconfig.json (as above)
   - biome.json (as above)
   - Justfile (as above)
   - .gitignore (as above)
   - .env.example (as above)

3. **Copy packages** (preserve git history with filter-branch or git-filter-repo)
   ```bash
   # Option A: Simple copy (loses history)
   cp -r ../rex/packages/spaces-shared packages/
   cp -r ../rex/packages/agent-spaces packages/
   cp -r ../rex/packages/asp-cli packages/
   cp -r ../rex/packages/spaces-api packages/
   cp -r ../rex/packages/spaces-ui packages/

   # Option B: Preserve history (recommended)
   # Use git-filter-repo to extract with history
   ```

4. **Update package references**
   - Change workspace dependencies from `"*"` to proper semver
   - Example: `"@lherron/agent-spaces": "^0.1.0"`

5. **Update tsconfig references**
   - Adjust paths for new directory structure
   - Remove any references to packages not in new repo

6. **Install and build**
   ```bash
   npm install
   npm run build
   npm run typecheck
   npm run lint
   ```

### Phase 3: Update Rex Monorepo

1. **Remove extracted packages**
   ```bash
   rm -rf packages/agent-spaces
   rm -rf packages/spaces-shared
   rm -rf packages/spaces-api
   rm -rf packages/spaces-ui
   rm -rf packages/asp-cli
   ```

2. **Update root tsconfig.json**
   - Remove references to deleted packages

3. **Update root package.json**
   - Remove workspace entries if using explicit paths
   - Remove related scripts (start:spaces-api, start:spaces-ui, etc.)

4. **Update control-plane dependency**
   ```json
   // packages/control-plane/package.json
   {
     "dependencies": {
       "@lherron/agent-spaces": "^0.1.0"  // Now external npm package
     }
   }
   ```

5. **Update Justfile**
   - Remove spaces-related commands
   - Or update them to use published packages

6. **Test control-plane integration**
   ```bash
   npm install
   npm run build
   npm run test
   ```

### Phase 4: Publish & Verify

1. **Publish from new repo** (in order)
   ```bash
   npm publish --workspace=@lherron/spaces-shared
   npm publish --workspace=@lherron/agent-spaces
   npm publish --workspace=@lherron/asp-cli
   npm publish --workspace=@lherron/spaces-api
   ```

2. **Update rex to use published packages**
   ```bash
   npm install @lherron/agent-spaces@latest
   ```

3. **Full integration test**
   ```bash
   # In rex repo
   npm run build
   npm run test
   just up  # Start all services
   # Verify spaces functionality works
   ```

---

## 7. Post-Migration Considerations

### 7.1 CI/CD

- Set up GitHub Actions in new repo (workflow provided above)
- Consider automated publishing on tag push
- Set up npm token as repository secret

### 7.2 Documentation

- Update README in both repos
- Update CLAUDE.md in rex to remove spaces references
- Create comprehensive docs in new repo

### 7.3 Versioning Strategy

- Use semantic versioning
- Consider a `0.x` series while stabilizing API
- Bump major version for breaking changes to public API

### 7.4 Breaking Changes in Rex

After extraction, these rex components need updates:

| Component | Change Required |
|-----------|-----------------|
| `control-plane` | Import from npm instead of workspace |
| `admin-router.ts` | Remove or update spaces endpoints |
| `Justfile` | Remove `start-spaces-*` commands |
| `CLAUDE.md` | Remove agent-spaces references |

### 7.5 Naming Considerations

Current names:
- `@lherron/agent-spaces` - Core library
- `@lherron/spaces-shared` - Shared types
- `@rex/spaces-ui` - UI (private)

Consider renaming for the standalone repo:
- `@agent-spaces/core`
- `@agent-spaces/types`
- `@agent-spaces/api`
- `@agent-spaces/ui`
- `@agent-spaces/cli`

This provides a cleaner namespace and avoids `@lherron` personal scope if open-sourcing.

---

## 8. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Breaking control-plane integration | Low | High | Comprehensive testing before removing from rex |
| Missing dependencies | Low | Medium | Audit dependencies before extraction |
| Version mismatch after publish | Medium | Low | Pin versions, use lock files |
| Build failures in new repo | Low | Medium | Copy build config exactly |
| Type incompatibilities | Low | Low | No shared types between repos |

---

## 9. Timeline Estimate

| Phase | Estimated Effort |
|-------|------------------|
| Phase 1: Prepare | 1-2 hours |
| Phase 2: Create New Repo | 2-4 hours |
| Phase 3: Update Rex | 1-2 hours |
| Phase 4: Publish & Verify | 1-2 hours |
| **Total** | **5-10 hours** |

---

## 10. Checklist

### Pre-Extraction
- [ ] All tests passing in rex
- [ ] Document current package versions
- [ ] Verify no undocumented dependencies
- [ ] Create new GitHub repo

### Extraction
- [ ] Create root config files
- [ ] Copy packages (with or without history)
- [ ] Update internal references
- [ ] Build successfully
- [ ] All tests passing

### Rex Cleanup
- [ ] Remove packages from rex
- [ ] Update tsconfig.json
- [ ] Update package.json
- [ ] Update Justfile
- [ ] Update CLAUDE.md
- [ ] Control-plane uses npm package
- [ ] All tests passing

### Publishing
- [ ] Publish packages in dependency order
- [ ] Verify npm install works in rex
- [ ] Full integration test
- [ ] Update documentation

---

## Appendix A: Full Package Dependency Analysis

### Direct Dependencies by Package

**spaces-shared (0 runtime deps)**
- devDependencies: @types/node

**agent-spaces (3 runtime deps)**
- esbuild: ^0.24.0
- gray-matter: ^4.0.3
- zod: ^3.23.8

**asp-cli (4 runtime deps)**
- @lherron/agent-spaces: *
- chalk: ^5.3.0
- commander: ^12.1.0
- ora: ^8.0.1

**spaces-api (6 runtime deps)**
- @lherron/agent-spaces: *
- @lherron/spaces-shared: *
- express: ^4.21.0
- mime-types: ^2.1.35
- node-pty: ^1.1.0
- ws: ^8.18.0

**spaces-ui (many React deps)**
- @lherron/spaces-shared: *
- React 19, Vite, Tailwind, Radix UI, CodeMirror, xterm
- (see package.json for full list)

### Packages That Import from agent-spaces

1. `asp-cli` - Full usage of catalog, space, materializer APIs
2. `spaces-api` - Full usage including filesystem utilities
3. `control-plane` - Limited usage: Catalog, SpaceStore, Materializer, MaterializeManifest

### Packages That Import from spaces-shared

1. `spaces-api` - All type definitions
2. `spaces-ui` - All type definitions via API client

---

## Appendix B: Integration Point Code

```typescript
// packages/control-plane/src/agent-spaces-integration.ts
// This is the ONLY file in rex that bridges agent-spaces with shared

import { Catalog, SpaceStore, Materializer, type MaterializeManifest } from '@lherron/agent-spaces';
import type { ProjectConfig, ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

// AgentSpacesService class manages:
// - Loading spaces from ~/.asp/spaces/
// - Composing and materializing spaces for bindings
// - Caching materialized spaces with TTL
// - Cleaning up expired materializations

// After extraction, this file continues to work unchanged
// because it imports from npm package instead of workspace
```

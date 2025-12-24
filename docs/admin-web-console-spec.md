# Admin Web Console (Control Plane)

## Summary
A web-based admin console for the control plane that lets operators manage projects and
bindings, inspect sessions/runs, and monitor overall system health. This document defines
features, UI structure, API surface, and a phased delivery plan.

## Goals
- Provide a single place to add/update/remove projects and bindings.
- Give a live dashboard of project/session health, activity, and runs.
- Make core control-plane actions discoverable and safe (confirmation, audit).
- Be deployable alongside the control plane with minimal configuration.

## Non-Goals (for MVP)
- Replacing gateway-native UIs (Discord, terminal). This is an admin surface.
- Deep code editing or repository manipulation.
- Fine-grained RBAC beyond a shared admin token.

## Primary Users
- Operators and maintainers of Rex control-plane deployments.
- Power users who manage multiple projects and sessions daily.

---

## Design System

### Aesthetic Direction: "Mission Control"
Inspired by NASA operations centers and high-end DevOps dashboards. Dark, utilitarian,
with status-driven accent colors and a technical engineering feel.

### Color Palette

#### Base Colors (Dark Mode - Primary)
| Token              | Value (OKLCH)              | Usage                           |
|--------------------|----------------------------|---------------------------------|
| `--background`     | `oklch(0.12 0.015 260)`    | Page background                 |
| `--foreground`     | `oklch(0.92 0.01 250)`     | Primary text                    |
| `--card`           | `oklch(0.16 0.015 260)`    | Card/panel backgrounds          |
| `--muted`          | `oklch(0.20 0.015 260)`    | Muted surfaces                  |
| `--muted-foreground` | `oklch(0.55 0.02 250)`   | Secondary text                  |
| `--border`         | `oklch(0.28 0.015 260)`    | Borders and dividers            |

#### Primary Accent (Cyan/Teal)
| Token              | Value (OKLCH)              | Usage                           |
|--------------------|----------------------------|---------------------------------|
| `--primary`        | `oklch(0.72 0.14 195)`     | Primary actions, active states  |
| `--primary-foreground` | `oklch(0.12 0.015 260)` | Text on primary backgrounds   |

#### Status Colors (Instrument Panel Indicators)
| Token              | Value (OKLCH)              | Usage                           |
|--------------------|----------------------------|---------------------------------|
| `--status-healthy` | `oklch(0.72 0.18 155)`     | Green - operational, success    |
| `--status-warning` | `oklch(0.78 0.16 85)`      | Amber - caution, queued         |
| `--status-error`   | `oklch(0.65 0.22 25)`      | Red - alert, failed             |
| `--status-active`  | `oklch(0.72 0.14 195)`     | Cyan - active, running          |
| `--status-idle`    | `oklch(0.45 0.02 250)`     | Dim - idle, offline             |

### Typography

#### Font Families
- **Display/UI**: `Outfit` - Modern geometric sans-serif for headings and UI text
- **Monospace**: `JetBrains Mono` - For IDs, paths, code, and data values

#### Type Scale
| Class              | Size    | Weight | Usage                           |
|--------------------|---------|--------|---------------------------------|
| `.data-value-lg`   | 30px    | Bold   | Primary metrics                 |
| `.data-value`      | 18px    | Semibold | Secondary metrics            |
| `.data-label`      | 10px    | Medium | Uppercase tracking labels       |
| Body text          | 14px    | Regular | General content                |
| Small              | 12px    | Regular | Captions, hints                |

### Visual Effects

#### Grid Pattern
Subtle 24px grid overlay for technical/engineering feel:
```css
.grid-pattern {
  background-image:
    linear-gradient(oklch(0.25 0.015 260 / 0.5) 1px, transparent 1px),
    linear-gradient(90deg, oklch(0.25 0.015 260 / 0.5) 1px, transparent 1px);
  background-size: 24px 24px;
}
```

#### Status Glow Effects
```css
.glow-healthy { box-shadow: 0 0 12px oklch(0.72 0.18 155 / 0.4); }
.glow-warning { box-shadow: 0 0 12px oklch(0.78 0.16 85 / 0.4); }
.glow-error   { box-shadow: 0 0 12px oklch(0.65 0.22 25 / 0.4); }
.glow-active  { box-shadow: 0 0 12px oklch(0.72 0.14 195 / 0.4); }
```

---

## Core Entities (current types)
- **ProjectConfig**: projectId, rootDir, createdAt, sessionBackend?, permissionPolicy?
- **Binding**: bindingId, gatewayId, conversation{kind, workspaceId?, channelId?, threadId?, userId?},
  projectId, createdAt (sessionId optional in shared types, not yet in protocol schema)
- **SessionRecord**: sessionId, projectId, status, createdAt, lastActivityAt, name?, description?,
  backendKind, backend?, gatewayMeta?
- **Run**: runId, projectId, sessionId?, status, createdAt, ui, progress?, toolHistory?

---

## Information Architecture

```
Rex Control
├── Dashboard (/)
│   ├── Metrics Summary (6 tiles)
│   ├── Active Runs Panel
│   ├── Project Health Grid
│   └── Activity Feed
├── Projects (/projects)
│   ├── List View (cards with stats)
│   ├── Create Modal
│   └── Detail View (/projects/:id) [Phase 1]
├── Sessions (/sessions)
│   ├── Filterable Table
│   ├── Status/Project/Backend Filters
│   └── Detail Drawer (/sessions/:id) [Phase 1]
├── Bindings (/bindings)
│   ├── Searchable Table
│   ├── Create Modal
│   └── Delete Confirmation
├── Gateways (/gateways)
│   ├── Gateway Cards (status, capabilities)
│   └── Test Message Modal
└── System (/system)
    ├── Server Info Panel
    ├── Health Checks
    └── Audit Log [Phase 2]
```

---

## Component Specifications

### Layout Components

#### Sidebar (`<Sidebar />`)
- Fixed position, 256px width
- Contains: Logo, navigation links, system status indicator
- Navigation items: Dashboard, Projects, Sessions, Bindings, Gateways, System
- Active state: highlighted with accent border/background
- Footer: "Control Plane Online" status with pulse indicator

#### Header (`<Header />`)
- Sticky, 64px height
- Contains: Page title + subtitle, system clock (UTC), notification bell, search
- Clock: Real-time update, monospace font

#### AppShell (`<AppShell />`)
- Wraps Sidebar + Header + main content area
- Uses React Router `<Outlet />` for view rendering

### Shared UI Components

#### StatusBadge (`<StatusBadge status={...} pulse? showDot? />`)
Displays status with colored indicator dot and uppercase label.

| Status      | Color           | Pulse |
|-------------|-----------------|-------|
| `active`    | Cyan            | Yes   |
| `running`   | Cyan            | Yes   |
| `healthy`   | Green           | No    |
| `completed` | Green           | No    |
| `online`    | Green           | Yes   |
| `queued`    | Amber           | No    |
| `warning`   | Amber           | No    |
| `degraded`  | Amber           | No    |
| `error`     | Red             | No    |
| `failed`    | Red             | No    |
| `idle`      | Muted           | No    |
| `offline`   | Muted           | No    |
| `archived`  | Muted           | No    |

#### MetricTile (`<MetricTile label value icon status? trend? />`)
Dashboard summary tile with icon, value, and optional trend indicator.
- Grid pattern background for visual texture
- Status-based border/background coloring

#### DataTable (`<DataTable columns data keyExtractor onRowClick? />`)
Generic table component for lists with:
- Column definitions with custom renderers
- Hover states for clickable rows
- Empty state handling

#### ActivityCard (`<ActivityCard activity />`)
Activity feed item showing:
- Icon based on activity type
- Description text
- Project ID badge
- Relative timestamp

### Modal Components

#### CreateProjectModal
Fields:
- Root Directory (required, monospace input)
- Project ID (auto-derived from rootDir, editable)
- Session Backend (radio: pi-session | agents-sdk-session)
- Permission Policy (select: ask | allow-all | deny-all)

#### CreateBindingModal
Fields:
- Gateway (dropdown of available gateways)
- Project (dropdown of projects)
- Conversation Type (radio: discord | terminal)
- Channel ID (if discord, monospace input)
- Thread ID (optional, if discord)

#### DeleteConfirmationModal
- Warning icon and title
- Summary of item being deleted
- Impact description
- Cancel and destructive Delete button

#### TestMessageModal
- Gateway info header
- Channel ID input (for discord)
- Message textarea
- Send status indicator (loading, success, error)

---

## Key Features

### 1) Dashboard
- **Summary tiles**: total projects, active sessions, queued/running runs, gateways online.
- **Activity feed**: most recent runs, last hooks, permissions awaiting action.
- **Project health grid**: active run, backend health, last activity, warnings.
- **Quick actions**: add project, add binding, send test message.

### 2) Projects
- List view with filters (backend kind, permission policy, status).
- Project detail view:
  - Metadata: rootDir, createdAt, backend config, permission policy.
  - Active run + last completed run.
  - Sessions table scoped to project.
  - Bindings for this project.
  - Actions: edit project config, remove project, restart backend (future API).

### 3) Sessions
- Global sessions table with filters (project, status, backend kind).
- Session detail drawer:
  - Name/description, status, last activity, backend refs.
  - Runs for this session.
  - Gateway metadata (discord channel/thread if present).
- Actions (future API): rename, archive, restart session backend.

### 4) Bindings
- List view with search by gatewayId, projectId, channel/thread.
- Create binding form (gatewayId + conversation ref + projectId).
- Delete binding with confirmation and impact warning.
- Optional: detect duplicates and show conflicts.

### 5) Gateways & Messaging
- Connected gateways list (id, kind, capabilities, last seen).
- Send test message to a channel/thread (uses /admin/send).

### 6) System / Diagnostics
- Server status: serverTime, uptime (future), stateDir, version hash.
- Health checks (future API): session backend health, permissions system, hook ingress.
- Audit log (future API): project and binding changes, session lifecycle.

---

## API Surface

### Existing (control-plane admin router)
| Method | Endpoint                      | Description                    |
|--------|-------------------------------|--------------------------------|
| GET    | `/admin/projects`             | List all projects              |
| POST   | `/admin/projects`             | Create/upsert project          |
| DELETE | `/admin/projects/:projectId`  | Delete project                 |
| GET    | `/admin/bindings`             | List all bindings              |
| POST   | `/admin/bindings`             | Create binding                 |
| DELETE | `/admin/bindings/:bindingId`  | Delete binding                 |
| GET    | `/admin/sessions`             | List all sessions              |
| GET    | `/admin/status`               | Server status                  |
| POST   | `/admin/send`                 | Send message via gateway       |

### Needed for full admin UX (proposed)
| Method | Endpoint                              | Description                    | Phase |
|--------|---------------------------------------|--------------------------------|-------|
| PATCH  | `/admin/projects/:projectId`          | Update project config          | 1     |
| GET    | `/admin/projects/:projectId/status`   | Project health + stats         | 1     |
| GET    | `/admin/runs`                         | List runs (filter by project/session) | 1 |
| GET    | `/admin/gateways`                     | List connected gateways        | 1     |
| POST   | `/admin/sessions/:sessionId/rename`   | Rename session                 | 2     |
| POST   | `/admin/sessions/:sessionId/archive`  | Archive session                | 2     |
| POST   | `/admin/sessions/:sessionId/restart`  | Restart session backend        | 2     |
| GET    | `/admin/audit`                        | Audit log entries              | 2     |
| GET    | `/admin/health`                       | Health check results           | 2     |

---

## UX & Interaction Notes
- All destructive actions require confirmation and show consequences.
- Form defaults: projectId derived from rootDir (matches registry behavior).
- Inline validation (missing rootDir, invalid ids).
- Surface token/auth errors with remediation guidance.

## Security
- MVP: x-rex-token header in the admin UI (stored in memory, not persisted).
- Future: SSO / OAuth, per-user audit trails, and fine-grained permissions.
- Always warn when the console is exposed beyond localhost.

## Performance & Data Refresh
- Polling cadence: 5-10s for dashboard metrics (configurable).
- Use /admin/status for quick project health snapshots.
- Cache project list and invalidate on write actions.

---

## Implementation Status

### Current State: Phase 2 Complete ✓

All planned frontend features have been implemented. The admin console is fully functional
and ready for integration testing with the backend.

**Build Output**: 401KB JS + 45KB CSS (gzipped: 113KB JS + 8KB CSS)

---

## Phased Delivery Plan

### Phase 0: MVP Foundation ✓ COMPLETE
**Goal**: Core navigation, CRUD operations, and basic monitoring.

#### Frontend Implementation Steps

1. **Project Setup** ✓
   - [x] Initialize Vite + React + TypeScript project
   - [x] Configure Tailwind CSS v4 with custom theme
   - [x] Set up path aliases (@/)
   - [x] Add required dependencies (react-router-dom, lucide-react, radix-ui)

2. **Design System** ✓
   - [x] Define Mission Control color palette in CSS variables
   - [x] Configure Outfit + JetBrains Mono typography
   - [x] Create utility classes (.data-label, .data-value, .grid-pattern)
   - [x] Implement status-based styling (glow effects, status colors)
   - [x] Light theme support with theme toggle

3. **Layout Components** ✓
   - [x] `Sidebar` with navigation and status indicator
   - [x] `Header` with page title and system clock
   - [x] `AppShell` wrapper with React Router outlet

4. **Shared UI Components** ✓
   - [x] `StatusBadge` with pulse animation
   - [x] `MetricTile` for dashboard stats
   - [x] `DataTable` for list views
   - [x] `ActivityCard` for activity feed
   - [x] `Button` variants (primary, outline, ghost, destructive)
   - [x] `Skeleton` loading components
   - [x] `InlineError` error display component

5. **View Pages** ✓
   - [x] `Dashboard` with metrics, project health, active sessions
   - [x] `Projects` list with cards, stats, create/delete modals
   - [x] `Sessions` table with status/project filters
   - [x] `Bindings` table with create/delete modals
   - [x] `Gateways` cards with test message modal
   - [x] `System` health checks and server info

6. **API Integration** ✓
   - [x] Create API client with fetch wrapper (`/src/lib/api-client.ts`)
   - [x] Implement x-rex-token header injection
   - [x] Add token entry modal on 401 (`LoginScreen`)
   - [x] `AuthContext` for auth state management
   - [x] `useApiData` hook with polling support
   - [x] `useApiMutation` hook for mutations
   - [x] Connect all views to live API

7. **Error Handling** ✓
   - [x] Global `ErrorBoundary` component
   - [x] `ToastContext` for notifications
   - [x] `InlineError` for recoverable errors
   - [x] Loading skeletons for all views

#### Backend Implementation Steps (Pending)

1. **Static File Serving**
   - [ ] Add static file middleware to control-plane HTTP server
   - [ ] Serve admin-ui dist from /admin/ path
   - [ ] Configure SPA fallback for client-side routing

2. **CORS Configuration**
   - [ ] Enable CORS for development (localhost:5173)
   - [ ] Restrict CORS in production

---

### Phase 1: Operator Quality-of-Life ✓ COMPLETE
**Goal**: Detailed views, project editing, and real-time events.

#### Frontend Implementation Steps

1. **Project Detail View** ✓
   - [x] Create `/projects/:projectId` route
   - [x] Show project metadata panel (stats grid)
   - [x] Display scoped sessions table (tabbed)
   - [x] Display scoped bindings list with add/delete
   - [x] Add edit config form (Settings tab)
   - [x] Delete project with confirmation

2. **Session Detail View** ✓
   - [x] Create `/sessions/:sessionId` route
   - [x] Show session metadata and status
   - [x] Display runs list for session (tabbed)
   - [x] Show gateway metadata (channel/thread names)
   - [x] Real-time event stream via SSE

3. **SSE Event Stream** ✓
   - [x] `useSessionEvents` hook for SSE connection
   - [x] Event type rendering (message, tool_use, thinking, error, etc.)
   - [x] Connection status indicator (Live/Connecting/Disconnected)
   - [x] Auto-reconnect on disconnect

4. **API Endpoints Added** ✓
   - [x] `getSession(sessionId)` - Get single session
   - [x] `getSessionDetail(sessionId)` - Session + runs
   - [x] `getSessionEvents(sessionId)` - Historical events
   - [x] `getSessionEventsStreamUrl(sessionId)` - SSE URL
   - [x] `getProject(projectId)` - Get single project
   - [x] `getProjectDetail(projectId)` - Project + sessions + bindings
   - [x] `updateProject(projectId, updates)` - Update project config

#### Backend Implementation Steps (Pending)

1. **New Endpoints**
   - [ ] `GET /admin/projects/:projectId` - Get single project
   - [ ] `PATCH /admin/projects/:projectId` - Update project config
   - [ ] `GET /admin/sessions/:sessionId` - Get single session
   - [ ] `GET /admin/sessions/:sessionId/runs` - Session runs
   - [ ] `GET /admin/sessions/:sessionId/events` - Historical events
   - [ ] `GET /admin/sessions/:sessionId/events/stream` - SSE stream
   - [ ] `GET /admin/gateways` - List connected gateways

---

### Phase 2: Ops & Debug ✓ COMPLETE
**Goal**: Runs monitoring, settings, and theme support.

#### Frontend Implementation Steps

1. **Runs Queue View** ✓
   - [x] Create `/runs` route
   - [x] Summary stats (queued, running, completed, failed)
   - [x] Filterable table by status/project
   - [x] Progress bar display
   - [x] Cancel run action
   - [x] 5-second polling for active monitoring

2. **Settings View** ✓
   - [x] Create `/settings` route
   - [x] Authentication section (view/copy/change token)
   - [x] Sign out functionality
   - [x] Theme selector (dark/light/system)
   - [x] About section (version, environment)

3. **Theme System** ✓
   - [x] `ThemeContext` with localStorage persistence
   - [x] System theme detection (prefers-color-scheme)
   - [x] Light mode CSS variables
   - [x] Theme-aware scrollbar styling

4. **Navigation Updates** ✓
   - [x] Added "Runs" to main navigation
   - [x] Added "Settings" to system section
   - [x] Visual separation between nav groups

5. **API Endpoints Added** ✓
   - [x] `listRuns(options)` - List runs with filters
   - [x] `getRun(runId)` - Get single run
   - [x] `cancelRun(runId)` - Cancel a run
   - [x] `getRunsSummary()` - Aggregated stats

#### Backend Implementation Steps (Pending)

1. **Runs Endpoints**
   - [ ] `GET /admin/runs` - List runs with filters
   - [ ] `GET /admin/runs/:runId` - Get single run
   - [ ] `POST /admin/runs/:runId/cancel` - Cancel run

2. **Future Enhancements**
   - [ ] Audit log infrastructure
   - [ ] Health check system
   - [ ] Session management (rename, archive, restart)

---

## Playwright Test Strategy

### Overview

The admin console should be tested with Playwright to ensure:
1. All navigation flows work correctly
2. CRUD operations function properly
3. Real-time features (SSE, polling) behave as expected
4. Error states are handled gracefully
5. Theme switching works across all views

### Test Environment Setup

#### Prerequisites
```bash
# Install Playwright
npm install -D @playwright/test

# Install browsers
npx playwright install

# Add to package.json scripts
"test:e2e": "playwright test",
"test:e2e:ui": "playwright test --ui",
"test:e2e:debug": "playwright test --debug"
```

#### Configuration (`playwright.config.ts`)
```typescript
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',

  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],

  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
  },
});
```

### Mock API Server

Create a mock server to simulate backend responses during testing:

#### File: `e2e/mocks/handlers.ts`
```typescript
import { http, HttpResponse } from 'msw';

export const handlers = [
  // Projects
  http.get('/admin/projects', () => {
    return HttpResponse.json({
      projects: [
        { projectId: 'test-project', rootDir: '/test', createdAt: new Date().toISOString() },
      ],
    });
  }),

  http.post('/admin/projects', async ({ request }) => {
    const body = await request.json();
    return HttpResponse.json({ ...body, createdAt: new Date().toISOString() });
  }),

  http.delete('/admin/projects/:projectId', () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Sessions
  http.get('/admin/sessions', () => {
    return HttpResponse.json({
      sessions: [
        {
          sessionId: 'sess-1',
          projectId: 'test-project',
          status: 'active',
          backendKind: 'pi-session',
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
        },
      ],
    });
  }),

  // Status
  http.get('/admin/status', () => {
    return HttpResponse.json({
      serverTime: new Date().toISOString(),
      stateDir: '/tmp/rex-state',
      version: '0.1.0',
      uptime: 3600,
    });
  }),

  // Bindings
  http.get('/admin/bindings', () => {
    return HttpResponse.json({ bindings: [] });
  }),
];
```

### Test Suites

#### 1. Authentication Tests (`e2e/auth.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Authentication', () => {
  test('shows login screen when not authenticated', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Connect to Control Plane')).toBeVisible();
    await expect(page.getByPlaceholder('Enter admin token')).toBeVisible();
  });

  test('logs in with valid token', async ({ page }) => {
    await page.goto('/');
    await page.fill('[placeholder="Enter admin token"]', 'valid-test-token');
    await page.click('button:has-text("Connect")');
    await expect(page.getByText('Dashboard')).toBeVisible();
  });

  test('shows error for invalid token', async ({ page }) => {
    // Mock 401 response
    await page.route('/admin/status', route =>
      route.fulfill({ status: 401, body: JSON.stringify({ error: 'Unauthorized' }) })
    );

    await page.goto('/');
    await page.fill('[placeholder="Enter admin token"]', 'invalid-token');
    await page.click('button:has-text("Connect")');
    await expect(page.getByText('Invalid token')).toBeVisible();
  });

  test('logs out and returns to login screen', async ({ page }) => {
    // Setup authenticated state
    await page.goto('/settings');
    await page.click('button:has-text("Sign Out")');
    await expect(page.getByText('Connect to Control Plane')).toBeVisible();
  });
});
```

#### 2. Navigation Tests (`e2e/navigation.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Navigation', () => {
  test.beforeEach(async ({ page }) => {
    // Setup authenticated state
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('navigates to all main views', async ({ page }) => {
    await page.goto('/');

    // Dashboard
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

    // Projects
    await page.click('a:has-text("Projects")');
    await expect(page).toHaveURL('/projects');
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();

    // Sessions
    await page.click('a:has-text("Sessions")');
    await expect(page).toHaveURL('/sessions');

    // Runs
    await page.click('a:has-text("Runs")');
    await expect(page).toHaveURL('/runs');

    // Bindings
    await page.click('a:has-text("Bindings")');
    await expect(page).toHaveURL('/bindings');

    // Gateways
    await page.click('a:has-text("Gateways")');
    await expect(page).toHaveURL('/gateways');

    // System
    await page.click('a:has-text("System")');
    await expect(page).toHaveURL('/system');

    // Settings
    await page.click('a:has-text("Settings")');
    await expect(page).toHaveURL('/settings');
  });

  test('navigates to detail views', async ({ page }) => {
    await page.goto('/projects');
    await page.click('[data-testid="project-card-test-project"]');
    await expect(page).toHaveURL('/projects/test-project');

    await page.goto('/sessions');
    await page.click('a:has-text("sess-1")');
    await expect(page).toHaveURL('/sessions/sess-1');
  });
});
```

#### 3. CRUD Operations Tests (`e2e/crud.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Project CRUD', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('creates a new project', async ({ page }) => {
    await page.goto('/projects');
    await page.click('button:has-text("Add Project")');

    await page.fill('[name="rootDir"]', '/path/to/project');
    await page.fill('[name="projectId"]', 'new-project');
    await page.click('button:has-text("Create Project")');

    await expect(page.getByText('Project created')).toBeVisible();
  });

  test('deletes a project with confirmation', async ({ page }) => {
    await page.goto('/projects/test-project');
    await page.click('button:has-text("Delete")');

    // Confirmation modal
    await expect(page.getByText('Delete Project')).toBeVisible();
    await page.click('button:has-text("Delete Project")');

    await expect(page.getByText('Project deleted')).toBeVisible();
    await expect(page).toHaveURL('/projects');
  });

  test('updates project settings', async ({ page }) => {
    await page.goto('/projects/test-project');
    await page.click('button:has-text("Settings")');
    await page.click('button:has-text("Edit Settings")');

    await page.selectOption('[name="permissionPolicy"]', 'allow-all');
    await page.click('button:has-text("Save Changes")');

    await expect(page.getByText('Project updated')).toBeVisible();
  });
});

test.describe('Binding CRUD', () => {
  test('creates a new binding', async ({ page }) => {
    await page.goto('/bindings');
    await page.click('button:has-text("Add Binding")');

    await page.fill('[name="gatewayId"]', 'discord-main');
    await page.selectOption('[name="projectId"]', 'test-project');
    await page.selectOption('[name="kind"]', 'discord');
    await page.fill('[name="channelId"]', '123456789');
    await page.click('button:has-text("Create Binding")');

    await expect(page.getByText('Binding created')).toBeVisible();
  });

  test('deletes a binding', async ({ page }) => {
    await page.goto('/bindings');
    await page.click('[data-testid="delete-binding-btn"]');
    await page.click('button:has-text("Delete")');

    await expect(page.getByText('Binding deleted')).toBeVisible();
  });
});
```

#### 4. Theme Tests (`e2e/theme.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Theme Switching', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('switches between dark and light themes', async ({ page }) => {
    await page.goto('/settings');

    // Default should be dark
    await expect(page.locator('html')).toHaveClass(/dark/);

    // Switch to light
    await page.click('button:has-text("Light")');
    await expect(page.locator('html')).toHaveClass(/light/);

    // Switch back to dark
    await page.click('button:has-text("Dark")');
    await expect(page.locator('html')).toHaveClass(/dark/);
  });

  test('persists theme selection', async ({ page }) => {
    await page.goto('/settings');
    await page.click('button:has-text("Light")');

    // Reload page
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/light/);
  });

  test('respects system preference', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/settings');
    await page.click('button:has-text("System")');

    await expect(page.locator('html')).toHaveClass(/light/);

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/dark/);
  });
});
```

#### 5. Error Handling Tests (`e2e/errors.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Error Handling', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('shows error state when API fails', async ({ page }) => {
    await page.route('/admin/projects', route =>
      route.fulfill({ status: 500, body: JSON.stringify({ error: 'Server error' }) })
    );

    await page.goto('/projects');
    await expect(page.getByText('Failed to load projects')).toBeVisible();
    await expect(page.getByText('Retry')).toBeVisible();
  });

  test('retries on error', async ({ page }) => {
    let callCount = 0;
    await page.route('/admin/projects', route => {
      callCount++;
      if (callCount === 1) {
        return route.fulfill({ status: 500 });
      }
      return route.fulfill({
        status: 200,
        body: JSON.stringify({ projects: [] }),
      });
    });

    await page.goto('/projects');
    await page.click('button:has-text("Retry")');
    await expect(page.getByText('No projects found')).toBeVisible();
  });

  test('shows toast on action error', async ({ page }) => {
    await page.route('/admin/projects', route => {
      if (route.request().method() === 'POST') {
        return route.fulfill({ status: 400, body: JSON.stringify({ error: 'Invalid project' }) });
      }
      return route.continue();
    });

    await page.goto('/projects');
    await page.click('button:has-text("Add Project")');
    await page.fill('[name="rootDir"]', '/invalid');
    await page.click('button:has-text("Create Project")');

    await expect(page.getByText('Failed to create project')).toBeVisible();
  });
});
```

#### 6. Real-time Features Tests (`e2e/realtime.spec.ts`)
```typescript
import { test, expect } from '@playwright/test';

test.describe('Real-time Features', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('shows live connection status for active session', async ({ page }) => {
    await page.goto('/sessions/active-session');

    // Should show connecting initially
    await expect(page.getByText('Connecting...')).toBeVisible();

    // Mock SSE connection
    // After connection, should show "Live"
    await expect(page.getByText('Live')).toBeVisible({ timeout: 5000 });
  });

  test('polls dashboard data', async ({ page }) => {
    let callCount = 0;
    await page.route('/admin/status', route => {
      callCount++;
      return route.fulfill({
        status: 200,
        body: JSON.stringify({
          serverTime: new Date().toISOString(),
          uptime: 3600 + callCount,
        }),
      });
    });

    await page.goto('/');

    // Wait for multiple polls (10s interval)
    await page.waitForTimeout(15000);
    expect(callCount).toBeGreaterThan(1);
  });

  test('runs view polls every 5 seconds', async ({ page }) => {
    let callCount = 0;
    await page.route('/admin/runs*', route => {
      callCount++;
      return route.fulfill({
        status: 200,
        body: JSON.stringify({ runs: [] }),
      });
    });

    await page.goto('/runs');
    await page.waitForTimeout(12000);
    expect(callCount).toBeGreaterThanOrEqual(2);
  });
});
```

### Test Data IDs

Add `data-testid` attributes to key elements for reliable selection:

```typescript
// Example additions to components
<div data-testid={`project-card-${project.projectId}`}>
<button data-testid="delete-binding-btn">
<tr data-testid={`session-row-${session.sessionId}`}>
```

### CI Integration

#### GitHub Actions (`.github/workflows/e2e.yml`)
```yaml
name: E2E Tests

on:
  push:
    branches: [main, rearch]
  pull_request:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install dependencies
        run: npm ci
        working-directory: packages/admin-ui

      - name: Install Playwright browsers
        run: npx playwright install --with-deps
        working-directory: packages/admin-ui

      - name: Run E2E tests
        run: npm run test:e2e
        working-directory: packages/admin-ui

      - uses: actions/upload-artifact@v4
        if: failure()
        with:
          name: playwright-report
          path: packages/admin-ui/playwright-report/
```

### Running Tests

```bash
# Run all tests
npm run test:e2e

# Run with UI mode (interactive)
npm run test:e2e:ui

# Run in debug mode
npm run test:e2e:debug

# Run specific test file
npx playwright test auth.spec.ts

# Run with specific browser
npx playwright test --project=chromium

# Generate HTML report
npx playwright show-report
```

---

## Tech Stack

### Frontend
- **Framework**: React 19 with TypeScript
- **Build**: Vite 7
- **Styling**: Tailwind CSS v4
- **Routing**: React Router v7
- **Icons**: Lucide React
- **UI Primitives**: Radix UI (Dialog, Tabs, Dropdown, Tooltip)
- **Animations**: tw-animate-css

### Backend Integration
- **API**: REST via fetch
- **Auth**: x-rex-token header
- **Real-time** (Phase 1+): WebSocket or SSE for live updates

---

## File Structure

```
packages/admin-ui/
├── public/
│   └── rex-icon.svg
├── src/
│   ├── components/
│   │   ├── layout/
│   │   │   ├── AppShell.tsx
│   │   │   ├── Header.tsx
│   │   │   ├── Sidebar.tsx
│   │   │   └── index.ts
│   │   └── ui/
│   │       ├── activity-card.tsx
│   │       ├── button.tsx
│   │       ├── data-table.tsx
│   │       ├── metric-tile.tsx
│   │       └── status-badge.tsx
│   ├── lib/
│   │   ├── mock-data.ts
│   │   └── utils.ts
│   ├── types/
│   │   └── api.ts
│   ├── views/
│   │   ├── Bindings.tsx
│   │   ├── Dashboard.tsx
│   │   ├── Gateways.tsx
│   │   ├── Projects.tsx
│   │   ├── Sessions.tsx
│   │   ├── System.tsx
│   │   └── index.ts
│   ├── App.tsx
│   ├── index.css
│   └── main.tsx
├── index.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

---

## Open Questions
- Do we want session-aware bindings in the admin UI now, or wait for protocol schema update?
- Should the admin UI support light mode, or is dark-only acceptable for ops tooling?
- What's the preferred approach for real-time updates: polling, WebSocket, or SSE?
- Should we add keyboard shortcuts for power users (e.g., Cmd+K for search)?

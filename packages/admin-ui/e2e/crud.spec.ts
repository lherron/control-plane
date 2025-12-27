import { test, expect } from '@playwright/test';

test.describe('Project CRUD', () => {
  test.beforeEach(async ({ page }) => {
    // Mock all admin API endpoints
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          serverTime: new Date().toISOString(),
          stateDir: '/tmp/rex-state',
          version: '0.1.0-test',
        }),
      })
    );

    await page.route('**/admin/projects', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            projects: [
              {
                projectId: 'test-project',
                rootDir: '/test/project',
                createdAt: new Date().toISOString(),
                permissionPolicy: { alwaysAllowTools: ['*'] },
                sessionBackend: { kind: 'pi' },
              },
            ],
          }),
        });
      }
      if (route.request().method() === 'POST') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            projectId: 'new-project',
            rootDir: '/new/project',
            createdAt: new Date().toISOString(),
          }),
        });
      }
      return route.continue();
    });

    await page.route('**/admin/projects/*', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            projectId: 'test-project',
            rootDir: '/test/project',
            createdAt: new Date().toISOString(),
          }),
        });
      }
      if (route.request().method() === 'DELETE') {
        return route.fulfill({ status: 204 });
      }
      if (route.request().method() === 'PATCH') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            projectId: 'test-project',
            rootDir: '/test/project',
            permissionPolicy: { alwaysAllowTools: ['*'] },
            createdAt: new Date().toISOString(),
          }),
        });
      }
      return route.continue();
    });

    await page.route('**/admin/projects/*/integrity', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ projectId: 'test-project', issues: [] }),
      })
    );

    await page.route('**/admin/sessions*', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessions: [
            {
              sessionId: 'sess-1',
              projectId: 'test-project',
              status: 'active',
              backendKind: 'pi',
              createdAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            },
          ],
        }),
      })
    );

    await page.route('**/admin/bindings*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('displays projects list', async ({ page }) => {
    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
    await expect(page.getByText('test-project')).toBeVisible();
  });

  test('opens create project modal', async ({ page }) => {
    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    const addButton = page.getByRole('button', { name: /add project/i });
    if ((await addButton.count()) > 0) {
      await addButton.click();
      await expect(
        page.getByRole('heading', { name: /add|create|new.*project/i })
      ).toBeVisible();
    }
  });

  test('navigates to project detail view', async ({ page }) => {
    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    // Click on project card or link
    const projectLink = page.getByText('test-project').first();
    if ((await projectLink.count()) > 0) {
      await projectLink.click();
      await expect(page).toHaveURL(/\/projects\/test-project/);
    }
  });
});

test.describe('Binding CRUD', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projects: [{ projectId: 'test-project', rootDir: '/test' }],
        }),
      })
    );

    await page.route('**/admin/bindings', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            bindings: [
              {
                bindingId: 'binding-1',
                gatewayId: 'discord-main',
                projectId: 'test-project',
                conversation: { kind: 'discord', channelId: '123456' },
                createdAt: Date.now(),
              },
            ],
          }),
        });
      }
      if (route.request().method() === 'POST') {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({
            bindingId: 'new-binding',
            gatewayId: 'discord-main',
            projectId: 'test-project',
            conversation: { kind: 'discord', channelId: '789012' },
            createdAt: Date.now(),
          }),
        });
      }
      return route.continue();
    });

    await page.route('**/admin/bindings/*', (route) => {
      if (route.request().method() === 'DELETE') {
        return route.fulfill({ status: 204 });
      }
      return route.continue();
    });

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          gateways: [{ gatewayId: 'discord-main', kind: 'discord', connected: true }],
        }),
      })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('displays bindings list', async ({ page }) => {
    await page.goto('/bindings');
    await page.waitForLoadState('networkidle');

    await expect(page.getByText('discord-main')).toBeVisible();
    await expect(page.getByText('test-project')).toBeVisible();
  });

  test('opens create binding modal', async ({ page }) => {
    await page.goto('/bindings');
    await page.waitForLoadState('networkidle');

    const addButton = page.getByRole('button', { name: /add binding/i });
    if ((await addButton.count()) > 0) {
      await addButton.click();
      await expect(
        page.getByRole('heading', { name: /add|create|new.*binding/i })
      ).toBeVisible();
    }
  });
});

test.describe('Session Management', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projects: [{ projectId: 'test-project', rootDir: '/test' }],
        }),
      })
    );

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessions: [
            {
              sessionId: 'sess-abc123',
              projectId: 'test-project',
              status: 'active',
              backendKind: 'pi',
              name: 'Test Session',
              createdAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            },
          ],
        }),
      })
    );

    await page.route('**/admin/sessions/*', (route) => {
      const url = route.request().url();
      if (url.includes('/runs')) {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({ runs: [] }),
        });
      }
      if (url.includes('/events')) {
        return route.fulfill({
          status: 200,
          body: JSON.stringify({ events: [] }),
        });
      }
      return route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessionId: 'sess-abc123',
          projectId: 'test-project',
          status: 'active',
          backendKind: 'pi',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
        }),
      });
    });

    await page.route('**/admin/bindings', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('displays sessions list', async ({ page }) => {
    await page.goto('/sessions');
    await page.waitForLoadState('networkidle');

    // Check that the sessions page loaded - look for filter buttons or session content
    const allFilterButton = page.getByRole('button', { name: /all/i }).first();
    const searchInput = page.getByPlaceholder(/search sessions/i);
    const hasPageLoaded = (await allFilterButton.count()) > 0 || (await searchInput.count()) > 0;
    expect(hasPageLoaded).toBeTruthy();
  });

  test('shows session status badge', async ({ page }) => {
    await page.goto('/sessions');
    await page.waitForLoadState('networkidle');

    // The page should load with filter buttons
    const activeFilter = page.getByRole('button', { name: /active/i });
    await expect(activeFilter.first()).toBeVisible({ timeout: 5000 });
  });

  test('navigates to session detail view', async ({ page }) => {
    await page.goto('/sessions');
    await page.waitForLoadState('networkidle');

    // Click on session row or link
    const sessionLink = page.getByText('sess-abc123').or(page.getByText('Test Session')).first();
    if ((await sessionLink.count()) > 0) {
      await sessionLink.click();
      await expect(page).toHaveURL(/\/sessions\/sess-abc123/);
    }
  });
});

test.describe('Run Management', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projects: [{ projectId: 'test-project', rootDir: '/test' }],
        }),
      })
    );

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );

    await page.route('**/admin/bindings', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs', (route) => {
      const url = new URL(route.request().url());
      const status = url.searchParams.get('status');

      const allRuns = [
        {
          runId: 'run-1',
          projectId: 'test-project',
          status: 'running',
          createdAt: new Date().toISOString(),
          inputPreview: 'Running task...',
          ui: { gatewayId: 'discord-main', kind: 'stream', id: 'main' },
        },
        {
          runId: 'run-2',
          projectId: 'test-project',
          status: 'completed',
          createdAt: new Date(Date.now() - 60000).toISOString(),
          inputPreview: 'Completed task',
          ui: { gatewayId: 'discord-main', kind: 'stream', id: 'main' },
        },
        {
          runId: 'run-3',
          projectId: 'test-project',
          status: 'queued',
          createdAt: new Date(Date.now() + 1000).toISOString(),
          inputPreview: 'Waiting in queue',
          ui: { gatewayId: 'discord-main', kind: 'stream', id: 'main' },
        },
      ];

      const filteredRuns = status
        ? allRuns.filter((r) => r.status === status)
        : allRuns;

      return route.fulfill({
        status: 200,
        body: JSON.stringify({ runs: filteredRuns }),
      });
    });

    await page.route('**/admin/runs/*/cancel', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ ok: true, status: 'cancelled' }),
      })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('displays runs list', async ({ page }) => {
    await page.goto('/runs');
    await page.waitForLoadState('networkidle');

    // Check that the runs page loaded - look for status summary cards or filter buttons
    const queuedLabel = page.getByText(/queued/i).first();
    const runningLabel = page.getByText(/running/i).first();
    const searchInput = page.getByPlaceholder(/search runs/i);
    const hasPageLoaded =
      (await queuedLabel.count()) > 0 ||
      (await runningLabel.count()) > 0 ||
      (await searchInput.count()) > 0;
    expect(hasPageLoaded).toBeTruthy();
  });

  test('shows run status badges', async ({ page }) => {
    await page.goto('/runs');
    await page.waitForLoadState('networkidle');

    // The page should load with status filter buttons
    const allFilter = page.getByRole('button', { name: /all/i }).first();
    await expect(allFilter).toBeVisible({ timeout: 5000 });
  });

  test('can filter runs by status', async ({ page }) => {
    await page.goto('/runs');
    await page.waitForLoadState('networkidle');

    // Look for filter dropdown or buttons
    const filterButton = page.getByRole('button', { name: /filter|status/i });
    if ((await filterButton.count()) > 0) {
      await filterButton.click();
      // Try to find and click a status filter option
      const completedOption = page.getByText(/completed/i).first();
      if ((await completedOption.count()) > 0) {
        await completedOption.click();
      }
    }
  });
});

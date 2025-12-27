import { test, expect } from '@playwright/test';

test.describe('Project Code + Dev Loop', () => {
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
          projects: [
            {
              projectId: 'test-project',
              rootDir: '/test/project',
              createdAt: new Date().toISOString(),
              sessionBackend: { kind: 'pi' },
              permissionPolicy: { alwaysAllowTools: ['*'] },
            },
          ],
        }),
      })
    );

    await page.route('**/admin/projects/test-project', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projectId: 'test-project',
          rootDir: '/test/project',
          createdAt: new Date().toISOString(),
          sessionBackend: { kind: 'pi' },
          permissionPolicy: { alwaysAllowTools: ['*'] },
          code: { skills: [], hooks: [], tools: [] },
        }),
      })
    );

    await page.route('**/admin/projects/test-project/code', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          skills: [
            {
              codeId: 'skill-1',
              kind: 'skill',
              name: 'release-notes',
              description: 'Release note formatting',
              markdown: '---\nname: release-notes\ndescription: Release note formatting\n---\n',
              contentHash: 'abcd',
              enabled: true,
              priority: 0,
              createdAt: Date.now(),
              createdBy: 'test',
              updatedAt: Date.now(),
              updatedBy: 'test',
              skillId: 'skill-cat-1',
              resources: [
                {
                  path: 'references/guide.md',
                  contentHash: 'ffff',
                  sizeBytes: 120,
                  lastUpdatedAt: Date.now(),
                },
              ],
            },
          ],
          hooks: [],
          tools: [],
        }),
      })
    );

    await page.route('**/admin/projects/test-project/materialize', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          manifest: {
            version: 1,
            projectId: 'test-project',
            generatedAt: Date.now(),
            entries: [],
          },
        }),
      })
    );

    await page.route('**/admin/projects/test-project/dematerialize', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projectId: 'test-project',
          manifestPath: '/tmp/manifest.json',
          created: ['skill-1'],
          updated: [],
          deleted: [],
          unchanged: [],
          systemPromptUpdated: false,
        }),
      })
    );

    await page.route('**/admin/projects/*/integrity', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ projectId: 'test-project', issues: [] }) })
    );

    await page.route('**/admin/sessions*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );
    await page.route('**/admin/bindings*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );
    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('shows code tab and dev loop controls', async ({ page }) => {
    await page.goto('/projects/test-project');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /code/i }).click();
    await expect(page.getByText('release-notes')).toBeVisible();

    await page.getByRole('button', { name: /unpack/i }).click();
    await expect(page.getByText(/last unpack/i)).toBeVisible();

    await page.getByRole('button', { name: /^Pack$/ }).click();
    await expect(page.getByText(/last pack/i)).toBeVisible();

    await page.getByRole('button', { name: /resources/i }).click();
    await expect(page.getByText('references/guide.md')).toBeVisible();
  });
});

test.describe('Session control panels', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ serverTime: new Date().toISOString() }) })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({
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
      })
    );

    await page.route('**/admin/projects/test-project', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projectId: 'test-project',
          rootDir: '/test/project',
          createdAt: new Date().toISOString(),
          permissionPolicy: { alwaysAllowTools: ['*'] },
          sessionBackend: { kind: 'pi' },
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
              status: 'idle',
              backendKind: 'pi',
              createdAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            },
          ],
        }),
      })
    );

    await page.route('**/admin/sessions/sess-abc123', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessionId: 'sess-abc123',
          projectId: 'test-project',
          status: 'idle',
          backendKind: 'pi',
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
        }),
      })
    );

    await page.route('**/admin/sessions/sess-abc123/runs', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.route('**/admin/sessions/sess-abc123/prompt/preview', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessionId: 'sess-abc123',
          runId: 'run-1',
          projectId: 'test-project',
          cwd: '/test/project',
          basePrompt: 'Base prompt',
          contextFiles: [],
          skills: [],
          tools: [],
          hooks: [],
          projectCode: { skills: [], hooks: [], tools: [] },
          injections: { skills: [], hooks: [], tools: [] },
          staticOverrides: { mode: 'append' },
          userPrompt: 'hello',
          settings: {
            queueMode: 'all',
            compaction: { enabled: false, reserveTokens: 0, keepRecentTokens: 0 },
            retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
            hookTimeout: 0,
            skills: { enabled: true },
          },
          model: { provider: 'anthropic', id: 'sonnet', thinkingLevel: 'low', contextWindow: 100000 },
          composedPrompt: 'Composed prompt',
          requestMessages: [
            { role: 'system', content: 'Composed prompt' },
            { role: 'user', content: 'hello' },
          ],
          timestamp: Date.now(),
          tokenEstimate: 100,
        }),
      })
    );

    await page.route('**/admin/sessions/sess-abc123/injections', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify([]) })
    );

    await page.route('**/admin/sessions/sess-abc123/prompt/patches', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify([]) })
    );

    await page.route('**/admin/bindings*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('renders prompt preview in control tab', async ({ page }) => {
    await page.goto('/sessions/sess-abc123');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /control/i }).click();
    await page.getByRole('button', { name: /preview/i }).click();

    const summary = page.locator('summary', { hasText: 'Composed Prompt' });
    await summary.click();
    await expect(summary).toBeVisible();
    await expect(
      page.locator('details', { has: summary }).locator('pre').filter({ hasText: 'Composed prompt' }).first()
    ).toBeVisible();
  });
});

test.describe('Run request inspector', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ serverTime: new Date().toISOString() }) })
    );

    await page.route('**/admin/runs/run-1', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          runId: 'run-1',
          projectId: 'test-project',
          sessionId: 'sess-abc123',
          status: 'completed',
          createdAt: new Date().toISOString(),
          input: { content: 'hello' },
          ui: {},
        }),
      })
    );

    await page.route('**/admin/sessions/sess-abc123/prompt/preview', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessionId: 'sess-abc123',
          runId: 'run-1',
          projectId: 'test-project',
          cwd: '/test/project',
          basePrompt: 'Base prompt',
          contextFiles: [],
          skills: [],
          tools: [],
          hooks: [],
          projectCode: { skills: [], hooks: [], tools: [] },
          injections: { skills: [], hooks: [], tools: [] },
          staticOverrides: { mode: 'append' },
          userPrompt: 'hello',
          settings: {
            queueMode: 'all',
            compaction: { enabled: false, reserveTokens: 0, keepRecentTokens: 0 },
            retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
            hookTimeout: 0,
            skills: { enabled: true },
          },
          model: { provider: 'anthropic', id: 'sonnet', thinkingLevel: 'low', contextWindow: 100000 },
          composedPrompt: 'Composed prompt',
          requestMessages: [
            { role: 'system', content: 'Composed prompt' },
            { role: 'user', content: 'hello' },
          ],
          timestamp: Date.now(),
          tokenEstimate: 100,
        }),
      })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('previews request messages', async ({ page }) => {
    await page.goto('/runs/run-1');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /preview/i }).click();
    const summary = page.locator('summary', { hasText: 'Request Messages' });
    await summary.click();
    await expect(summary).toBeVisible();
    await expect(
      page.locator('details', { has: summary }).locator('pre').filter({ hasText: 'Composed prompt' }).first()
    ).toBeVisible();
  });
});

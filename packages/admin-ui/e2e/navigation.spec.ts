import { test, expect } from '@playwright/test';

test.describe('Authentication', () => {
  test('shows login screen when not authenticated', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Verify login screen elements
    await expect(page.getByText('Rex Control')).toBeVisible();
    await expect(page.getByText('Mission Control Console')).toBeVisible();
    await expect(page.getByText('Authentication Required')).toBeVisible();
    await expect(page.getByPlaceholder('Enter x-rex-token')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect to Control Plane' })).toBeVisible();

    await page.screenshot({ path: 'e2e/screenshots/login-screen.png', fullPage: true });
  });

  test('connect button is disabled without token', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const connectButton = page.getByRole('button', { name: 'Connect to Control Plane' });
    await expect(connectButton).toBeDisabled();
  });

  test('connect button is enabled with token', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.fill('[placeholder="Enter x-rex-token"]', 'test-token');
    const connectButton = page.getByRole('button', { name: 'Connect to Control Plane' });
    await expect(connectButton).toBeEnabled();
  });

  test('shows error when login fails', async ({ page }) => {
    // Mock API to return 401
    await page.route('**/admin/status', route =>
      route.fulfill({ status: 401, body: JSON.stringify({ error: 'Unauthorized' }) })
    );

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.fill('[placeholder="Enter x-rex-token"]', 'invalid-token');
    await page.click('button:has-text("Connect to Control Plane")');

    // Should show error message
    await expect(page.getByText(/invalid|unauthorized|failed/i)).toBeVisible({ timeout: 5000 });
  });
});

test.describe('Navigation (with mocked auth)', () => {
  test.beforeEach(async ({ page }) => {
    // Mock all admin API endpoints to bypass auth
    await page.route('**/admin/status', route =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          serverTime: new Date().toISOString(),
          stateDir: '/tmp/rex-state',
          version: '0.1.0-test',
        }),
      })
    );

    await page.route('**/admin/projects', route =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          projects: [
            {
              projectId: 'test-space',
              rootDir: '/test',
              createdAt: new Date().toISOString(),
              permissionPolicy: { alwaysAllowTools: ['*'] },
              sessionBackend: { kind: 'pi' },
            },
          ],
        }),
      })
    );

    await page.route('**/admin/projects/*/integrity', route =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ projectId: 'test-space', issues: [] }),
      })
    );

    await page.route('**/admin/sessions', route =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({
          sessions: [
            {
              sessionId: 'sess-1',
              projectId: 'test-space',
              status: 'active',
              backendKind: 'pi',
              createdAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            },
          ],
        }),
      })
    );

    await page.route('**/admin/bindings', route =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', route =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', route =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.route('**/admin/catalog/**', route =>
      route.fulfill({ status: 200, body: JSON.stringify([]) })
    );

    await page.route('**/admin/audit**', route =>
      route.fulfill({ status: 200, body: JSON.stringify([]) })
    );

    await page.route('**/admin/projects/*/guardrails', route =>
      route.fulfill({ status: 200, body: JSON.stringify({}) })
    );

    // Set auth token in session storage
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('navigates to dashboard after login', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Should show dashboard
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'e2e/screenshots/dashboard.png', fullPage: true });
  });

  test('navigates to Projects page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Projects")');
    await expect(page).toHaveURL('/projects');
    // The Projects view shows project cards rather than a heading
    await expect(page.getByPlaceholder('Search projects...')).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/projects.png', fullPage: true });
  });

  test('navigates to Sessions page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Sessions")');
    await expect(page).toHaveURL('/sessions');
    await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/sessions.png', fullPage: true });
  });

  test('navigates to Runs page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Runs")');
    await expect(page).toHaveURL('/runs');
    await page.screenshot({ path: 'e2e/screenshots/runs.png', fullPage: true });
  });

  test('navigates to Bindings page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Bindings")');
    await expect(page).toHaveURL('/bindings');
    await page.screenshot({ path: 'e2e/screenshots/bindings.png', fullPage: true });
  });

  test('navigates to Gateways page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Gateways")');
    await expect(page).toHaveURL('/gateways');
    await page.screenshot({ path: 'e2e/screenshots/gateways.png', fullPage: true });
  });

  test('navigates to Catalog page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Catalog")');
    await expect(page).toHaveURL('/catalog');
    await page.screenshot({ path: 'e2e/screenshots/catalog.png', fullPage: true });
  });

  test('navigates to Audit page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Audit")');
    await expect(page).toHaveURL('/audit');
    await page.screenshot({ path: 'e2e/screenshots/audit.png', fullPage: true });
  });

  test('navigates to Guardrails page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Guardrails")');
    await expect(page).toHaveURL('/guardrails');
    await page.screenshot({ path: 'e2e/screenshots/guardrails.png', fullPage: true });
  });

  test('navigates to System page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Health")');
    await expect(page).toHaveURL('/system');
    await page.screenshot({ path: 'e2e/screenshots/system.png', fullPage: true });
  });

  test('navigates to Settings page', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.click('a:has-text("Settings")');
    await expect(page).toHaveURL('/settings');
    await page.screenshot({ path: 'e2e/screenshots/settings.png', fullPage: true });
  });
});

test.describe('Theme Switching', () => {
  test.beforeEach(async ({ page }) => {
    // Mock API endpoints
    await page.route('**/admin/status', route =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('defaults to dark theme', async ({ page }) => {
    await page.goto('/settings');
    await page.waitForLoadState('networkidle');

    await expect(page.locator('html')).toHaveClass(/dark/);
  });

  test('can switch to light theme', async ({ page }) => {
    await page.goto('/settings');
    await page.waitForLoadState('networkidle');

    // Find and click the Light theme button (exact match)
    const lightButton = page.getByRole('button', { name: /^Light/ });
    if (await lightButton.count() > 0) {
      await lightButton.click();
      await expect(page.locator('html')).toHaveClass(/light/);
      await page.screenshot({ path: 'e2e/screenshots/light-theme.png', fullPage: true });
    }
  });
});

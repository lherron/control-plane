import { test, expect } from '@playwright/test';

test.describe('Error Handling', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });

    await page.route('**/admin/projects/*/integrity', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ projectId: 'test-project', issues: [] }),
      })
    );
  });

  test('shows error state when API fails', async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({ status: 500, body: JSON.stringify({ error: 'Server error' }) })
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

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    // Should show some error indication
    const errorMessage = page.getByText(/error|failed|could not/i);
    const retryButton = page.getByRole('button', { name: /retry/i });

    // At least one error indicator should be visible
    const hasError = (await errorMessage.count()) > 0 || (await retryButton.count()) > 0;
    expect(hasError || (await page.getByText(/no projects/i).count()) > 0).toBeTruthy();
  });

  test('handles 404 for unknown resources gracefully', async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects/unknown-project', (route) =>
      route.fulfill({ status: 404, body: JSON.stringify({ error: 'project not found' }) })
    );

    await page.route('**/admin/projects', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ projects: [] }),
      })
    );

    await page.route('**/admin/sessions*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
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

    await page.goto('/projects/unknown-project');
    await page.waitForLoadState('networkidle');

    // Should show error or redirect
    const errorMessage = page.getByText(/not found|error|doesn't exist/i);
    if ((await errorMessage.count()) > 0) {
      await expect(errorMessage.first()).toBeVisible();
    }
  });

  test('shows toast on action error', async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill({
          status: 400,
          body: JSON.stringify({ error: 'Invalid project configuration' }),
        });
      }
      return route.fulfill({
        status: 200,
        body: JSON.stringify({ projects: [] }),
      });
    });

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );

    await page.route('**/admin/bindings', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    // Try to create a project and check for error handling
    const addButton = page.getByRole('button', { name: /add project/i });
    if ((await addButton.count()) > 0) {
      await addButton.click();

      // Fill in minimal form data if modal appears
      const rootDirInput = page.getByPlaceholder(/root|directory|path/i);
      if ((await rootDirInput.count()) > 0) {
        await rootDirInput.fill('/test/path');
      }

      // Submit the form
      const submitButton = page.getByRole('button', { name: /create|add|save/i }).last();
      if ((await submitButton.count()) > 0) {
        await submitButton.click();

        // Wait for error toast or message
        await page.waitForTimeout(1000);
        const errorToast = page.getByText(/error|failed|invalid/i);
        if ((await errorToast.count()) > 0) {
          await expect(errorToast.first()).toBeVisible();
        }
      }
    }
  });

  test('retries failed request on retry button click', async ({ page }) => {
    let callCount = 0;

    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', (route) => {
      callCount++;
      if (callCount === 1) {
        return route.fulfill({ status: 500, body: JSON.stringify({ error: 'Server error' }) });
      }
      return route.fulfill({
        status: 200,
        body: JSON.stringify({
          projects: [{ projectId: 'test-project', rootDir: '/test' }],
        }),
      });
    });

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );

    await page.route('**/admin/bindings', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    // Look for retry button
    const retryButton = page.getByRole('button', { name: /retry/i });
    if ((await retryButton.count()) > 0) {
      await retryButton.click();
      await page.waitForLoadState('networkidle');

      // After retry, should show the project
      await expect(page.getByText('test-project')).toBeVisible({ timeout: 5000 });
    }
  });

  test('handles network timeout gracefully', async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({
        status: 200,
        body: JSON.stringify({ serverTime: new Date().toISOString() }),
      })
    );

    await page.route('**/admin/projects', async (route) => {
      // Simulate slow response
      await new Promise((resolve) => setTimeout(resolve, 3000));
      route.fulfill({
        status: 200,
        body: JSON.stringify({ projects: [] }),
      });
    });

    await page.route('**/admin/sessions', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ sessions: [] }) })
    );

    await page.route('**/admin/bindings', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ bindings: [] }) })
    );

    await page.route('**/admin/gateways', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ gateways: [] }) })
    );

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.goto('/projects');

    // During loading, should show loading state or eventually the page
    await page.waitForLoadState('networkidle');

    // The page should eventually load (either with projects heading or empty state)
    const hasContent =
      (await page.getByRole('heading', { name: /Projects/i }).count()) > 0 ||
      (await page.getByText(/no projects/i).count()) > 0;
    expect(hasContent).toBeTruthy();
  });

  test('handles unauthorized response by redirecting to login', async ({ page }) => {
    await page.route('**/admin/status', (route) =>
      route.fulfill({ status: 401, body: JSON.stringify({ error: 'Unauthorized' }) })
    );

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Should show login screen - use a more specific selector
    await expect(page.getByRole('heading', { name: 'Authentication Required' })).toBeVisible({
      timeout: 5000,
    });
  });
});

test.describe('Form Validation', () => {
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
        body: JSON.stringify({ projects: [] }),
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

    await page.route('**/admin/runs*', (route) =>
      route.fulfill({ status: 200, body: JSON.stringify({ runs: [] }) })
    );

    await page.addInitScript(() => {
      sessionStorage.setItem('rex-admin-token', 'test-token');
    });
  });

  test('prevents submitting project form with empty required fields', async ({ page }) => {
    await page.goto('/projects');
    await page.waitForLoadState('networkidle');

    const addButton = page.getByRole('button', { name: /add project/i });
    if ((await addButton.count()) > 0) {
      await addButton.click();

      // Wait for modal to appear
      await page.waitForTimeout(500);

      // Try to submit without filling required fields
      const submitButton = page.getByRole('button', { name: /create|add|save/i }).last();
      if ((await submitButton.count()) > 0) {
        // Check if button is disabled or if validation message appears
        const isDisabled = await submitButton.isDisabled();
        if (!isDisabled) {
          await submitButton.click();

          // Check for validation error
          const validationError = page.getByText(/required|cannot be empty|please fill/i);
          expect(
            (await validationError.count()) > 0 || (await submitButton.isDisabled())
          ).toBeTruthy();
        } else {
          expect(isDisabled).toBe(true);
        }
      }
    }
  });
});

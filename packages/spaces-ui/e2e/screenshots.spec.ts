import { test, expect } from '@playwright/test';

const seedApi = async (page: Parameters<typeof test>[0]['page']) => {
	await page.addInitScript(() => {
		sessionStorage.setItem('rex-spaces-token', 'dev');
	});

	await page.route('**/api/config', async (route) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				catalogDir: '/tmp/catalog',
				spacesDir: '/tmp/spaces',
				tempDir: '/tmp/asp',
			}),
		});
	});

	await page.route('**/api/spaces', async (route) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify([
				{
					name: 'alpha',
					path: '/tmp/spaces/alpha',
					description: 'First space',
					refsCount: { skills: 1, hooks: 0, tools: 0, commands: 0, total: 1 },
					localCount: { skills: 0, hooks: 1, tools: 0, commands: 0, total: 1 },
					warnings: [],
				},
				{
					name: 'bravo',
					path: '/tmp/spaces/bravo',
					description: 'Design helpers',
					refsCount: { skills: 2, hooks: 1, tools: 0, commands: 0, total: 3 },
					localCount: { skills: 1, hooks: 0, tools: 1, commands: 0, total: 2 },
					warnings: [{ kind: 'missing_ref', message: 'Missing catalog ref skill:legacy', ref: 'skill:legacy' }],
				},
			]),
		});
	});

	await page.route('**/api/catalog?*', async (route) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify([
				{ id: 'code-review', type: 'skill', name: 'Code Review', description: 'Review quality', usageCount: 3 },
				{ id: 'prompt-router', type: 'skill', name: 'Prompt Router', description: 'Route to the right expert', usageCount: 1 },
			]),
		});
	});
};

test('capture core ui screenshots', async ({ page }) => {
	await seedApi(page);

	await page.goto('/spaces');
	await expect(page.getByRole('heading', { name: 'Spaces', level: 2 })).toBeVisible();
	await expect(page.locator('span.font-medium', { hasText: 'alpha' })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots/spaces.png', fullPage: true });

	await page.goto('/catalog');
	await expect(page.getByRole('heading', { name: 'Catalog', level: 2 })).toBeVisible();
	await expect(page.getByText('Code Review')).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots/catalog.png', fullPage: true });

	await page.goto('/compose');
	await expect(page.getByRole('heading', { name: 'Compose', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots/compose.png', fullPage: true });

	await page.goto('/archives');
	await expect(page.getByRole('heading', { name: 'Archives', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots/archives.png', fullPage: true });

	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots/settings.png', fullPage: true });
});

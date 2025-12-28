import { test, expect } from '@playwright/test';

test('spaces list renders with mocked api', async ({ page }) => {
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
			]),
		});
	});

	await page.goto('/');

	await expect(page.getByRole('heading', { name: 'Spaces', level: 2 })).toBeVisible();
await expect(page.locator('span.font-medium', { hasText: 'alpha' })).toBeVisible();
	await expect(page.getByText('First space')).toBeVisible();
});

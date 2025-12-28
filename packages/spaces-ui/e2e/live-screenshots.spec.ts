import { test, expect } from '@playwright/test';

test('capture live screenshots', async ({ page }) => {
	const token = process.env.REX_TOKEN || 'dev';

	await page.addInitScript((value: string) => {
		sessionStorage.setItem('rex-spaces-token', value);
	}, token);

	const waitConfig = page.waitForResponse((resp) => resp.url().includes('/api/config'));
	const waitSpaces = page.waitForResponse((resp) => resp.url().includes('/api/spaces'));

	await page.goto('/spaces');
	const configResp = await waitConfig;
	const spacesResp = await waitSpaces;

	expect(configResp.status()).toBe(200);
	expect(spacesResp.status()).toBe(200);

	await expect(page.getByRole('heading', { name: 'Spaces', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots-live/spaces.png', fullPage: true });

	await page.goto('/catalog');
	await expect(page.getByRole('heading', { name: 'Catalog', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots-live/catalog.png', fullPage: true });

	await page.goto('/compose');
	await expect(page.getByRole('heading', { name: 'Compose', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots-live/compose.png', fullPage: true });

	await page.goto('/archives');
	await expect(page.getByRole('heading', { name: 'Archives', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots-live/archives.png', fullPage: true });

	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();
	await page.screenshot({ path: 'e2e/screenshots-live/settings.png', fullPage: true });
});

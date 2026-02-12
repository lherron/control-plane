/**
 * Browser client - connects to Chrome via CDP and provides Playwright automation.
 *
 * Expects Chrome running with: --remote-debugging-port=9222
 */

import { type Browser, type BrowserContext, type Page, chromium } from 'playwright-core';

export interface BrowserClientOptions {
	cdpUrl?: string;
}

export interface TabInfo {
	targetId: string;
	url: string;
	title: string;
}

export interface SnapshotResult {
	snapshot: string;
	url: string;
	title: string;
}

export interface ActResult {
	ok: true;
	url: string;
}

export type ActKind =
	| 'click'
	| 'dblclick'
	| 'type'
	| 'press'
	| 'hover'
	| 'select'
	| 'wait'
	| 'scroll';

export interface ActOptions {
	kind: ActKind;
	ref?: string;
	text?: string;
	key?: string;
	values?: string[];
	submit?: boolean;
	direction?: 'up' | 'down';
	timeMs?: number;
	waitForText?: string;
}

const DEFAULT_CDP_URL = 'http://127.0.0.1:9222';

let browser: Browser | null = null;
let context: BrowserContext | null = null;

async function ensureBrowser(cdpUrl: string): Promise<BrowserContext> {
	if (context) return context;

	browser = await chromium.connectOverCDP(cdpUrl);
	const contexts = browser.contexts();

	// When connecting via CDP, we must use existing contexts (cannot create new ones)
	if (contexts.length === 0) {
		throw new Error('No browser contexts found. Chrome must have at least one context available.');
	}

	context = contexts[0];

	return context;
}

export async function connect(opts: BrowserClientOptions = {}): Promise<void> {
	const cdpUrl = opts.cdpUrl ?? DEFAULT_CDP_URL;
	await ensureBrowser(cdpUrl);
}

export async function disconnect(): Promise<void> {
	if (browser) {
		await browser.close();
		browser = null;
		context = null;
	}
}

export async function isConnected(): Promise<boolean> {
	return browser?.isConnected() ?? false;
}

export async function listTabs(opts: BrowserClientOptions = {}): Promise<TabInfo[]> {
	const cdpUrl = opts.cdpUrl ?? DEFAULT_CDP_URL;
	const ctx = await ensureBrowser(cdpUrl);

	// Get all pages from the browser (not just the context)
	const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];

	return pages.map((page) => ({
		targetId: pageToTargetId(page),
		url: page.url(),
		title: '', // Would need to await page.title() for each
	}));
}

export async function navigate(
	url: string,
	opts: BrowserClientOptions = {},
): Promise<{ url: string; targetId: string }> {
	const cdpUrl = opts.cdpUrl ?? DEFAULT_CDP_URL;
	const ctx = await ensureBrowser(cdpUrl);

	const pages = ctx.pages();
	const page = pages[0];

	// When connecting via CDP, we must use existing pages (cannot create new ones)
	if (!page) {
		throw new Error(
			'No pages available in browser. Please open a tab in Chrome before navigating.',
		);
	}

	await page.goto(url, { waitUntil: 'domcontentloaded' });

	return {
		url: page.url(),
		targetId: pageToTargetId(page),
	};
}

export async function snapshot(
	opts: BrowserClientOptions & { targetId?: string } = {},
): Promise<SnapshotResult> {
	const page = await getPage(opts);

	// Use Playwright's experimental AI snapshot if available
	const pageWithSnapshot = page as Page & {
		_snapshotForAI?: (opts: { timeout: number }) => Promise<{ full: string }>;
	};

	let snapshotText: string;

	if (pageWithSnapshot._snapshotForAI) {
		const result = await pageWithSnapshot._snapshotForAI({ timeout: 5000 });
		snapshotText = result.full;
	} else {
		// Fallback: get accessibility tree
		// biome-ignore lint/suspicious/noExplicitAny: Playwright accessibility API not in types
		const snapshot = await (page as any).accessibility?.snapshot();
		snapshotText = JSON.stringify(snapshot, null, 2);
	}

	return {
		snapshot: snapshotText,
		url: page.url(),
		title: await page.title(),
	};
}

export async function screenshot(
	opts: BrowserClientOptions & {
		targetId?: string;
		fullPage?: boolean;
		path?: string;
	} = {},
): Promise<{ buffer: Buffer; path?: string }> {
	const page = await getPage(opts);

	const buffer = await page.screenshot({
		fullPage: opts.fullPage ?? false,
		type: 'png',
	});

	if (opts.path) {
		const fs = await import('node:fs/promises');
		await fs.writeFile(opts.path, buffer);
	}

	return { buffer, path: opts.path };
}

export async function act(
	options: ActOptions,
	clientOpts: BrowserClientOptions & { targetId?: string } = {},
): Promise<ActResult> {
	const page = await getPage(clientOpts);

	switch (options.kind) {
		case 'click': {
			if (!options.ref) throw new Error('ref required for click');
			const locator = refToLocator(page, options.ref);
			await locator.click();
			break;
		}

		case 'dblclick': {
			if (!options.ref) throw new Error('ref required for dblclick');
			const locator = refToLocator(page, options.ref);
			await locator.dblclick();
			break;
		}

		case 'type': {
			if (!options.ref) throw new Error('ref required for type');
			if (options.text === undefined) throw new Error('text required for type');
			const locator = refToLocator(page, options.ref);
			await locator.fill(options.text);
			if (options.submit) {
				await locator.press('Enter');
			}
			break;
		}

		case 'press': {
			if (!options.key) throw new Error('key required for press');
			await page.keyboard.press(options.key);
			break;
		}

		case 'hover': {
			if (!options.ref) throw new Error('ref required for hover');
			const locator = refToLocator(page, options.ref);
			await locator.hover();
			break;
		}

		case 'select': {
			if (!options.ref) throw new Error('ref required for select');
			if (!options.values?.length) throw new Error('values required for select');
			const locator = refToLocator(page, options.ref);
			await locator.selectOption(options.values);
			break;
		}

		case 'wait': {
			if (options.timeMs) {
				await page.waitForTimeout(options.timeMs);
			}
			if (options.waitForText) {
				await page.getByText(options.waitForText).waitFor({ state: 'visible' });
			}
			break;
		}

		case 'scroll': {
			const direction = options.direction ?? 'down';
			const delta = direction === 'down' ? 500 : -500;
			await page.mouse.wheel(0, delta);
			break;
		}
	}

	return { ok: true, url: page.url() };
}

export async function evaluate(
	expression: string,
	opts: BrowserClientOptions & { targetId?: string } = {},
): Promise<unknown> {
	const page = await getPage(opts);
	return await page.evaluate(expression);
}

export async function closePage(
	opts: BrowserClientOptions & { targetId?: string } = {},
): Promise<void> {
	const page = await getPage(opts);
	await page.close();
}

// --- Helpers ---

async function getPage(opts: BrowserClientOptions & { targetId?: string }): Promise<Page> {
	const cdpUrl = opts.cdpUrl ?? DEFAULT_CDP_URL;
	const ctx = await ensureBrowser(cdpUrl);
	const pages = ctx.pages();

	if (opts.targetId) {
		const page = pages.find((p) => pageToTargetId(p) === opts.targetId);
		if (!page) throw new Error(`Page not found: ${opts.targetId}`);
		return page;
	}

	// When there are no pages, try to get them again or use the first available page
	if (pages.length === 0) {
		// When connecting via CDP, we should use existing pages from the browser
		// Refresh the page list as Chrome might have pages that weren't visible initially
		const updatedPages = ctx.pages();
		if (updatedPages.length === 0) {
			throw new Error('No pages available. Navigate to a URL first or open a page in Chrome.');
		}
		return updatedPages[0];
	}

	return pages[0];
}

function pageToTargetId(page: Page): string {
	// Playwright doesn't expose CDP target IDs directly, use URL hash as identifier
	const url = page.url();
	let hash = 0;
	for (let i = 0; i < url.length; i++) {
		hash = ((hash << 5) - hash + url.charCodeAt(i)) | 0;
	}
	return `page_${Math.abs(hash).toString(16)}`;
}

function refToLocator(page: Page, ref: string) {
	// Refs from Playwright's accessibility snapshot look like "e3", "e72" etc.
	// They use the aria-ref locator engine
	if (ref.startsWith('/')) {
		// XPath
		return page.locator(`xpath=${ref}`);
	}
	if (ref.startsWith('#') || ref.startsWith('.') || ref.includes(':')) {
		// CSS selector or Playwright pseudo-selector (e.g. :has-text)
		return page.locator(ref);
	}
	if (/^e\d+$/.test(ref)) {
		// Aria ref from snapshot (e.g. e72)
		return page.locator(`aria-ref=${ref}`);
	}
	// Fallback to raw locator
	return page.locator(ref);
}

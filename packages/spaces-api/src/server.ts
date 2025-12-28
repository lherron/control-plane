import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import {
	Catalog,
	Materializer,
	SpaceStore,
	atomicWrite,
	atomicWriteJson,
	computeContentHash,
	dirExists,
	ensureDir,
	fileExists,
	listSubdirs,
	packSpace,
	parseCatalogRef,
	parseCommandFrontmatter,
	parseSkillFrontmatter,
	readJsonOrNull,
	remove,
	unpackSpace,
	validateArchive,
	extractJSDocMetadata,
} from '@lherron/agent-spaces';
import type {
	ArchivePackResult,
	ArchiveUnpackResult,
	ArchiveValidateResult,
	CatalogItemDetail,
	CatalogItemSummary,
	CatalogItemType,
	CountByType,
	FileReadResponse,
	MaterializeManifest,
	ResolvedMerge,
	ResolvedMergeItem,
	ResolvedCommandItem,
	ResolvedHookItem,
	ResolvedSkillItem,
	ResolvedToolItem,
	SpaceDetail,
	SpaceJson,
	SpaceSummary,
	SpaceWarning,
	SpacesApiConfig,
} from '@lherron/spaces-shared';
import { JobManager } from './jobs.js';
import { assertSafeRelativePath, assertWithinRoots, resolveWithinRoot, sanitizeSpaceName } from './paths.js';
import { checkSpaceIntegrity } from './integrity.js';
import { commandTemplate, hookTemplate, skillTemplate, toolTemplate } from './templates.js';
import type { SpacesApiRuntimeConfig } from './config.js';
import { TerminalManager } from './terminal.js';

interface ServerState {
	config: SpacesApiRuntimeConfig;
	catalog: Catalog;
	materializer: Materializer;
	jobs: JobManager;
	terminal: TerminalManager;
}

const JSON_LIMIT = '5mb';

export function createApp(config: SpacesApiRuntimeConfig, terminal?: TerminalManager) {
	const app = express();
	const catalog = new Catalog({ rootDir: config.catalogDir });
	const state: ServerState = {
		config,
		catalog,
		materializer: new Materializer({ catalog }),
		jobs: new JobManager(),
		terminal: terminal ?? new TerminalManager([config.spacesDir, config.tempDir]),
	};

	app.use((req, res, next) => {
		const origin = req.headers.origin;
		if (origin) {
			if (!config.allowedOrigins?.includes(origin)) {
				return res.status(403).json({ error: 'forbidden origin' });
			}
			res.setHeader('Access-Control-Allow-Origin', origin);
			res.setHeader('Vary', 'Origin');
		}
		res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Rex-Token');
		res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
		if (req.method === 'OPTIONS') {
			return res.status(204).end();
		}
		return next();
	});

	app.use(express.json({ limit: JSON_LIMIT }));

	app.get('/health', (_req, res) => res.json({ ok: true }));

	app.use('/api', (req, res, next) => {
		const token = req.header('x-rex-token') ?? (typeof req.query.token === 'string' ? req.query.token : undefined);
		if (!token || token !== config.authToken) {
			return res.status(401).json({ error: 'unauthorized' });
		}
		return next();
	});

	app.get('/api/config', (_req, res) => {
		const response: SpacesApiConfig = {
			catalogDir: config.catalogDir,
			spacesDir: config.spacesDir,
			tempDir: config.tempDir,
			claudePath: config.claudePath,
			configPath: config.configPath,
			allowedOrigins: config.allowedOrigins,
		};
		return res.json(response);
	});

	app.patch('/api/config', async (req, res) => {
		try {
			const payload = req.body as Partial<SpacesApiConfig>;
			await ensureDir(config.catalogDir);
			await ensureDir(config.spacesDir);
			await ensureDir(config.tempDir);
			const { writeStoredConfig } = await import('./config.js');
			await writeStoredConfig({
				catalogDir: payload.catalogDir ?? config.catalogDir,
				spacesDir: payload.spacesDir ?? config.spacesDir,
				tempDir: payload.tempDir ?? config.tempDir,
				claudePath: payload.claudePath ?? config.claudePath,
				allowedOrigins: payload.allowedOrigins ?? config.allowedOrigins,
			}, config.configPath);
			return res.json({ ok: true });
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update config' });
		}
	});

	app.get('/api/spaces', async (_req, res) => {
		try {
			await ensureDir(config.spacesDir);
			const dirs = await listSubdirs(config.spacesDir);
			const summaries: SpaceSummary[] = [];
			for (const dir of dirs) {
				const name = sanitizeSpaceName(dir);
				const spaceRoot = join(config.spacesDir, name);
				const summary = await buildSpaceSummary(state, name, spaceRoot);
				if (summary) summaries.push(summary);
			}
			return res.json(summaries);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to list spaces' });
		}
	});

	app.post('/api/spaces', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.body?.name ?? req.body?.space ?? req.body?.spaceName ?? '');
			const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
			const spaceRoot = join(config.spacesDir, name);
			await ensureDir(spaceRoot);
			const store = new SpaceStore({ name, rootDir: spaceRoot, catalog: state.catalog });
			await store.init({ description });
			return res.json(await buildSpaceDetail(state, name, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create space' });
		}
	});

	app.get('/api/spaces/:space', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const spaceRoot = join(config.spacesDir, name);
			const detail = await buildSpaceDetail(state, name, spaceRoot);
			return res.json(detail);
		} catch (error) {
			return res.status(404).json({ error: error instanceof Error ? error.message : 'Space not found' });
		}
	});

	app.patch('/api/spaces/:space', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const spaceRoot = join(config.spacesDir, name);
			const spaceJson = await loadSpaceJson(spaceRoot);
			const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
			if (description !== undefined) {
				spaceJson.description = description;
				await saveSpaceJson(spaceRoot, spaceJson);
			}
			return res.json(await buildSpaceDetail(state, name, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update space' });
		}
	});

	app.delete('/api/spaces/:space', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const spaceRoot = join(config.spacesDir, name);
			if (!(await dirExists(spaceRoot))) {
				return res.status(404).json({ error: 'space not found' });
			}
			await remove(spaceRoot);
			return res.status(204).end();
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to delete space' });
		}
	});

	app.get('/api/spaces/:space/integrity', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const spaceRoot = join(config.spacesDir, name);
			const spaceJson = await loadSpaceJson(spaceRoot);
			const result = await checkSpaceIntegrity(name, spaceJson, spaceRoot, state.catalog);
			return res.json(result);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to check integrity' });
		}
	});

	app.post('/api/spaces/:space/refs', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const refs = Array.isArray(req.body?.refs) ? req.body.refs : [];
			const spaceRoot = join(config.spacesDir, name);
			const store = await loadSpaceStore(state, name, spaceRoot);
			await store.use(refs);
			return res.json(await buildSpaceDetail(state, name, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to add refs' });
		}
	});

	app.delete('/api/spaces/:space/refs', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const ref = req.body?.ref;
			if (typeof ref !== 'string') throw new Error('ref required');
			const spaceRoot = join(config.spacesDir, name);
			const store = await loadSpaceStore(state, name, spaceRoot);
			await store.drop(ref);
			return res.json(await buildSpaceDetail(state, name, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to remove ref' });
		}
	});

	app.post('/api/spaces/:space/local/:type', async (req, res) => {
		try {
			const name = sanitizeSpaceName(req.params.space);
			const type = req.params.type as CatalogItemType;
			const localName = typeof req.body?.name === 'string' ? req.body.name : undefined;
			if (!localName) throw new Error('name required');
			const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
			const events = Array.isArray(req.body?.events) ? req.body.events : undefined;
			const spaceRoot = join(config.spacesDir, name);
			const spaceJson = await loadSpaceJson(spaceRoot);

			switch (type) {
				case 'skill': {
					const relDir = join('skills', localName);
					const relPath = join(relDir, 'SKILL.md');
					const fullPath = resolveWithinRoot(spaceRoot, relPath);
					await ensureDir(join(spaceRoot, relDir));
					await atomicWrite(fullPath, skillTemplate(localName, description));
					spaceJson.local.skills.push({ name: localName, path: relPath, description });
					break;
				}
				case 'hook': {
					const relPath = join('hooks', 'src', `${localName}.ts`);
					const fullPath = resolveWithinRoot(spaceRoot, relPath);
					await ensureDir(join(spaceRoot, 'hooks', 'src'));
					await atomicWrite(fullPath, hookTemplate(localName, events ?? ['PreToolUse']));
					spaceJson.local.hooks.push({ name: localName, path: relPath, events: events ?? [] });
					break;
				}
				case 'tool': {
					const relPath = join('tools', 'src', `${localName}.ts`);
					const fullPath = resolveWithinRoot(spaceRoot, relPath);
					await ensureDir(join(spaceRoot, 'tools', 'src'));
					await atomicWrite(fullPath, toolTemplate(localName, description));
					spaceJson.local.tools.push({ name: localName, path: relPath, description });
					break;
				}
				case 'command': {
					const relPath = join('commands', `${localName}.md`);
					const fullPath = resolveWithinRoot(spaceRoot, relPath);
					await ensureDir(join(spaceRoot, 'commands'));
					await atomicWrite(fullPath, commandTemplate(localName, description));
					spaceJson.local.commands.push({ name: localName, path: relPath, description });
					break;
				}
				default:
					throw new Error('invalid type');
			}

			await saveSpaceJson(spaceRoot, spaceJson);
			return res.json(await buildSpaceDetail(state, name, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create local item' });
		}
	});

	app.patch('/api/spaces/:space/local/:type/:name', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const type = req.params.type as CatalogItemType;
			const itemName = req.params.name;
			const spaceRoot = join(config.spacesDir, spaceName);
			const spaceJson = await loadSpaceJson(spaceRoot);

			const newName = typeof req.body?.newName === 'string' ? req.body.newName : undefined;
			const newPath = typeof req.body?.path === 'string' ? req.body.path : undefined;
			const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
			const events = Array.isArray(req.body?.events) ? req.body.events : undefined;

			const entries = getLocalEntries(spaceJson, type);
			const entry = entries.find((local) => local.name === itemName);
			if (!entry) throw new Error('local item not found');

			if (newName) {
				entry.name = newName;
			}
			if (description !== undefined && 'description' in entry) {
				entry.description = description;
			}
			if (events && 'events' in entry) {
				entry.events = events;
			}
			if (newPath) {
				assertSafeRelativePath(newPath, 'path');
				const fromPath = resolveWithinRoot(spaceRoot, entry.path);
				const toPath = resolveWithinRoot(spaceRoot, newPath);
				if (await fileExists(fromPath)) {
					await ensureDir(dirname(toPath));
					await atomicWrite(toPath, await readFileContent(fromPath));
					await remove(fromPath);
				}
				entry.path = newPath;
			}

			await saveSpaceJson(spaceRoot, spaceJson);
			return res.json(await buildSpaceDetail(state, spaceName, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update local item' });
		}
	});

	app.delete('/api/spaces/:space/local/:type/:name', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const type = req.params.type as CatalogItemType;
			const itemName = req.params.name;
			const spaceRoot = join(config.spacesDir, spaceName);
			const spaceJson = await loadSpaceJson(spaceRoot);
			const entries = getLocalEntries(spaceJson, type);
			const entryIndex = entries.findIndex((local) => local.name === itemName);
			if (entryIndex === -1) throw new Error('local item not found');
			const [entry] = entries.splice(entryIndex, 1);
			if (req.body?.deleteFiles && entry.path) {
				const fullPath = resolveWithinRoot(spaceRoot, entry.path);
				if (await fileExists(fullPath)) {
					await remove(fullPath);
				}
			}
			await saveSpaceJson(spaceRoot, spaceJson);
			return res.json(await buildSpaceDetail(state, spaceName, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to delete local item' });
		}
	});

	app.get('/api/spaces/:space/file', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const path = String(req.query.path ?? '');
			const spaceRoot = join(config.spacesDir, spaceName);
			const fullPath = resolveWithinRoot(spaceRoot, path);
			const content = await readFileContent(fullPath);
			const { sizeBytes, mtimeMs } = await statFile(fullPath);
			const etag = computeContentHash(content);
			const response: FileReadResponse = {
				path,
				content,
				encoding: 'utf8',
				sizeBytes,
				mtimeMs,
				etag,
			};
			return res.json(response);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to read file' });
		}
	});

	app.put('/api/spaces/:space/file', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const path = String(req.body?.path ?? '');
			const content = String(req.body?.content ?? '');
			const ifMatch = typeof req.body?.etag === 'string' ? req.body.etag : undefined;
			const spaceRoot = join(config.spacesDir, spaceName);
			const fullPath = resolveWithinRoot(spaceRoot, path);
			if (ifMatch && (await fileExists(fullPath))) {
				const existing = await readFileContent(fullPath);
				const existingEtag = computeContentHash(existing);
				if (existingEtag !== ifMatch) {
					return res.status(409).json({ error: 'etag mismatch' });
				}
			}
			await ensureDir(dirname(fullPath));
			await atomicWrite(fullPath, content);
			return res.json({ ok: true });
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to write file' });
		}
	});

	app.post('/api/spaces/:space/promote', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const type = req.body?.type as CatalogItemType;
			const name = String(req.body?.name ?? '');
			const catalogId = typeof req.body?.catalogId === 'string' ? req.body.catalogId : name;
			const overwrite = Boolean(req.body?.overwrite);
			if (!name || !type) throw new Error('name and type required');
			const spaceRoot = join(config.spacesDir, spaceName);
			const spaceJson = await loadSpaceJson(spaceRoot);
			const entry = getLocalEntries(spaceJson, type).find((local) => local.name === name);
			if (!entry) throw new Error('local item not found');
			const fullPath = resolveWithinRoot(spaceRoot, entry.path);
			const content = await readFileContent(fullPath);

			await promoteLocalToCatalog(state, type, catalogId, content, overwrite, entry);
			return res.json({ ok: true });
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to promote item' });
		}
	});

	app.post('/api/spaces/:space/inject', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const catalogRef = String(req.body?.catalogRef ?? '');
			const asLocalName = typeof req.body?.asLocalName === 'string' ? req.body.asLocalName : undefined;
			const overwrite = Boolean(req.body?.overwrite);
			if (!catalogRef) throw new Error('catalogRef required');
			const { type, id } = parseCatalogRef(catalogRef);
			const localName = asLocalName ?? id;
			const spaceRoot = join(config.spacesDir, spaceName);
			const spaceJson = await loadSpaceJson(spaceRoot);
			await injectCatalogItem(state, type, id, localName, spaceRoot, spaceJson, overwrite);
			await saveSpaceJson(spaceRoot, spaceJson);
			return res.json(await buildSpaceDetail(state, spaceName, spaceRoot));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to inject item' });
		}
	});

	app.post('/api/spaces/:space/materialize', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.params.space);
			const spaceRoot = join(config.spacesDir, spaceName);
			const outputDir = resolveSpaceOutputDir(config, req.body?.outputDir, spaceRoot);
			const format = req.body?.format === 'standalone' ? 'standalone' : 'plugin';
			const clean = Boolean(req.body?.clean);
			const store = await loadSpaceStore(state, spaceName, spaceRoot);
			const manifest = await state.materializer.materialize(store, {
				outputDir,
				format,
				clean,
			});
			return res.json(mapMaterializeManifest(manifest));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to materialize space' });
		}
	});

	app.get('/api/catalog', async (req, res) => {
		try {
			const type = (req.query.type as CatalogItemType | undefined) ?? undefined;
			const list = await listCatalog(state, type);
			return res.json(list);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to list catalog' });
		}
	});

	app.post('/api/catalog/:type', async (req, res) => {
		try {
			const type = req.params.type as CatalogItemType;
			const id = typeof req.body?.id === 'string' ? req.body.id : undefined;
			const name = typeof req.body?.name === 'string' ? req.body.name : id;
			if (!id || !name) throw new Error('id required');
			const description = typeof req.body?.description === 'string' ? req.body.description : undefined;

			const detail = await writeCatalogItem(state, type, id, {
				name,
				description,
				typescript: req.body?.typescript,
				markdown: req.body?.markdown,
				schema: req.body?.schema,
				events: req.body?.events,
				allowedTools: req.body?.allowedTools,
			});
			return res.json(detail);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create catalog item' });
		}
	});

	app.get('/api/catalog/:type/:id', async (req, res) => {
		try {
			const type = req.params.type as CatalogItemType;
			const id = req.params.id;
			const detail = await readCatalogItem(state, type, id);
			return res.json(detail);
		} catch (error) {
			return res.status(404).json({ error: error instanceof Error ? error.message : 'Catalog item not found' });
		}
	});

	app.put('/api/catalog/:type/:id', async (req, res) => {
		try {
			const type = req.params.type as CatalogItemType;
			const id = req.params.id;
			const detail = await writeCatalogItem(state, type, id, {
				name: req.body?.name ?? id,
				description: req.body?.description,
				typescript: req.body?.typescript,
				markdown: req.body?.markdown,
				schema: req.body?.schema,
				events: req.body?.events,
				allowedTools: req.body?.allowedTools,
			});
			return res.json(detail);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update catalog item' });
		}
	});

	app.delete('/api/catalog/:type/:id', async (req, res) => {
		try {
			const type = req.params.type as CatalogItemType;
			const id = req.params.id;
			await deleteCatalogItem(state, type, id);
			return res.status(204).end();
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to delete catalog item' });
		}
	});

	app.get('/api/catalog/skills/:id/resources', async (req, res) => {
		try {
			const id = req.params.id;
			const resources = await state.catalog.skills.listResources(id);
			return res.json(resources);
		} catch (error) {
			return res.status(404).json({ error: error instanceof Error ? error.message : 'Skill not found' });
		}
	});

	app.post('/api/catalog/skills/:id/resources', async (req, res) => {
		try {
			const id = req.params.id;
			const path = String(req.body?.path ?? '');
			const content = req.body?.contentBase64
				? Buffer.from(String(req.body.contentBase64), 'base64')
				: Buffer.from(String(req.body?.content ?? ''), 'utf8');
			assertSafeRelativePath(path, 'resource path');
			const resource = await state.catalog.skills.writeResource(id, path, content);
			return res.json(resource);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to write resource' });
		}
	});

	app.delete('/api/catalog/skills/:id/resources', async (req, res) => {
		try {
			const id = req.params.id;
			const path = String(req.body?.path ?? '');
			assertSafeRelativePath(path, 'resource path');
			const fullPath = join(config.catalogDir, 'skills', id, path);
			await remove(fullPath);
			return res.status(204).end();
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to delete resource' });
		}
	});

	app.post('/api/compose/resolve', async (req, res) => {
		try {
			const spaces = Array.isArray(req.body?.spaces) ? req.body.spaces : [];
			const stores = await loadSpaceStores(state, spaces);
			const resolved = await state.materializer.resolve(stores);
			return res.json(mapResolvedMerge(resolved));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to resolve composition' });
		}
	});

	app.post('/api/compose/materialize', async (req, res) => {
		try {
			const spaces = Array.isArray(req.body?.spaces) ? req.body.spaces : [];
			const stores = await loadSpaceStores(state, spaces);
			const outputDir = resolveComposeOutputDir(config, req.body?.outputDir, spaces.join('-'));
			const format = req.body?.format === 'standalone' ? 'standalone' : 'plugin';
			const clean = Boolean(req.body?.clean);
			const manifest = await state.materializer.materialize(stores, {
				outputDir,
				format,
				clean,
			});
			return res.json(mapMaterializeManifest(manifest));
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to materialize composition' });
		}
	});

	app.post('/api/jobs/materialize', async (req, res) => {
		try {
			const spaces = Array.isArray(req.body?.spaces) ? req.body.spaces : [];
			const jobId = state.jobs.create(async (emit) => {
				emit({ timestamp: Date.now(), level: 'info', message: 'Resolving spaces' });
				const stores = await loadSpaceStores(state, spaces);
				const outputDir = resolveComposeOutputDir(config, req.body?.outputDir, spaces.join('-'));
				const format = req.body?.format === 'standalone' ? 'standalone' : 'plugin';
				const clean = Boolean(req.body?.clean);
				emit({ timestamp: Date.now(), level: 'info', message: 'Materializing output' });
				const manifest = await state.materializer.materialize(stores, {
					outputDir,
					format,
					clean,
				});
				return mapMaterializeManifest(manifest);
			});
			return res.json({ id: jobId });
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create job' });
		}
	});

	app.post('/api/jobs/resolve', async (req, res) => {
		try {
			const spaces = Array.isArray(req.body?.spaces) ? req.body.spaces : [];
			const jobId = state.jobs.create(async (emit) => {
				emit({ timestamp: Date.now(), level: 'info', message: 'Resolving composition' });
				const stores = await loadSpaceStores(state, spaces);
				const resolved = await state.materializer.resolve(stores);
				return mapResolvedMerge(resolved);
			});
			return res.json({ id: jobId });
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create job' });
		}
	});

	app.get('/api/jobs/:id', (req, res) => {
		const job = state.jobs.get(req.params.id);
		if (!job) return res.status(404).json({ error: 'job not found' });
		return res.json(job);
	});

	app.get('/api/jobs/:id/events', (req, res) => {
		const jobId = req.params.id;
		const existing = state.jobs.get(jobId);
		if (!existing) return res.status(404).json({ error: 'job not found' });

		res.setHeader('Content-Type', 'text/event-stream');
		res.setHeader('Cache-Control', 'no-cache');
		res.setHeader('Connection', 'keep-alive');
		res.flushHeaders();

		const events = state.jobs.getEvents(jobId);
		for (const event of events) {
			res.write(`data: ${JSON.stringify(event)}\n\n`);
		}

		const unsubscribe = state.jobs.subscribe(jobId, (event) => {
			res.write(`data: ${JSON.stringify(event)}\n\n`);
		});

		req.on('close', () => {
			unsubscribe();
		});
	});

	app.post('/api/archives/pack', async (req, res) => {
		try {
			const spaceName = sanitizeSpaceName(req.body?.space ?? req.body?.spaceName ?? '');
			const outputPath = resolveArchiveOutput(config, req.body?.outputPath, spaceName);
			const spaceRoot = join(config.spacesDir, spaceName);
			await packSpace(spaceRoot, outputPath, {
				createdBy: req.body?.createdBy,
			});
			const result: ArchivePackResult = { archivePath: outputPath };
			return res.json(result);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to pack archive' });
		}
	});

	app.post('/api/archives/validate', async (req, res) => {
		try {
			const archivePath = String(req.body?.archivePath ?? '');
			assertWithinRoots(archivePath, [config.tempDir]);
			const result = await validateArchive(archivePath);
			return res.json(result as ArchiveValidateResult);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to validate archive' });
		}
	});

	app.post('/api/archives/unpack', async (req, res) => {
		try {
			const archivePath = String(req.body?.archivePath ?? '');
			const spaceName = sanitizeSpaceName(req.body?.space ?? req.body?.spaceName ?? '');
			assertWithinRoots(archivePath, [config.tempDir]);
			const outputDir = join(config.spacesDir, spaceName);
			if (await dirExists(outputDir)) {
				if (!req.body?.overwrite) {
					return res.status(409).json({ error: 'space already exists' });
				}
				await remove(outputDir);
			}
			await ensureDir(outputDir);
			const unpackResult = await unpackSpace(archivePath, outputDir);
			const result: ArchiveUnpackResult = {
				files: unpackResult.files,
				meta: unpackResult.meta,
				outputDir,
			};
			return res.json(result);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to unpack archive' });
		}
	});

	app.post('/api/terminal/start', async (req, res) => {
		try {
			const command = String(req.body?.command ?? '');
			if (!command) throw new Error('command required');
			const args = Array.isArray(req.body?.args) ? req.body.args : [];
			const cwd = String(req.body?.cwd ?? config.spacesDir);
			assertWithinRoots(cwd, [config.spacesDir, config.tempDir]);
			const session = await state.terminal.startSession({
				command,
				args,
				cwd,
				cols: req.body?.cols,
				rows: req.body?.rows,
				env: req.body?.env,
			});
			return res.json(session);
		} catch (error) {
			return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to start terminal' });
		}
	});

	return app;
}

async function loadSpaceStore(state: ServerState, name: string, rootDir: string): Promise<SpaceStore> {
	const store = new SpaceStore({ name, rootDir, catalog: state.catalog });
	await store.load();
	return store;
}

async function loadSpaceStores(state: ServerState, names: string[]): Promise<SpaceStore[]> {
	const stores: SpaceStore[] = [];
	for (const spaceName of names) {
		const name = sanitizeSpaceName(spaceName);
		const rootDir = join(state.config.spacesDir, name);
		stores.push(await loadSpaceStore(state, name, rootDir));
	}
	return stores;
}

async function loadSpaceJson(spaceRoot: string): Promise<SpaceJson> {
	const json = await readJsonOrNull<SpaceJson>(join(spaceRoot, '.asp', 'space.json'));
	if (!json) throw new Error('space.json not found');
	return json;
}

async function saveSpaceJson(spaceRoot: string, json: SpaceJson): Promise<void> {
	await ensureDir(join(spaceRoot, '.asp'));
	await atomicWriteJson(join(spaceRoot, '.asp', 'space.json'), json);
}

function getLocalEntries(spaceJson: SpaceJson, type: CatalogItemType) {
	switch (type) {
		case 'skill':
			return spaceJson.local.skills;
		case 'hook':
			return spaceJson.local.hooks;
		case 'tool':
			return spaceJson.local.tools;
		case 'command':
			return spaceJson.local.commands;
		default:
			throw new Error('invalid type');
	}
}

async function buildSpaceSummary(
	state: ServerState,
	name: string,
	spaceRoot: string,
): Promise<SpaceSummary | null> {
	const spaceJson = await readJsonOrNull<SpaceJson>(join(spaceRoot, '.asp', 'space.json'));
	if (!spaceJson) return null;
	const warnings = await buildWarnings(state, spaceJson, spaceRoot);
	const refsCount = countRefs(spaceJson);
	const localCount = countLocal(spaceJson);
	const lastBuiltAt = await findLastBuiltAt(spaceRoot);
	return {
		name,
		path: spaceRoot,
		description: spaceJson.description,
		refsCount,
		localCount,
		lastBuiltAt,
		warnings,
	};
}

async function buildSpaceDetail(
	state: ServerState,
	name: string,
	spaceRoot: string,
): Promise<SpaceDetail> {
	const spaceJson = await loadSpaceJson(spaceRoot);
	const warnings = await buildWarnings(state, spaceJson, spaceRoot);
	return {
		name,
		path: spaceRoot,
		description: spaceJson.description,
		spaceJson,
		refs: spaceJson.refs,
		local: spaceJson.local,
		warnings,
	};
}

function countRefs(spaceJson: SpaceJson): CountByType {
	const counts: CountByType = { skills: 0, hooks: 0, tools: 0, commands: 0, total: 0 };
	for (const ref of spaceJson.refs) {
		const { type } = parseCatalogRef(ref.catalog);
		if (type === 'skill') counts.skills += 1;
		if (type === 'hook') counts.hooks += 1;
		if (type === 'tool') counts.tools += 1;
		if (type === 'command') counts.commands += 1;
		counts.total += 1;
	}
	return counts;
}

function countLocal(spaceJson: SpaceJson): CountByType {
	const counts: CountByType = {
		skills: spaceJson.local.skills.length,
		hooks: spaceJson.local.hooks.length,
		tools: spaceJson.local.tools.length,
		commands: spaceJson.local.commands.length,
		total:
			spaceJson.local.skills.length +
			spaceJson.local.hooks.length +
			spaceJson.local.tools.length +
			spaceJson.local.commands.length,
	};
	return counts;
}

async function buildWarnings(
	state: ServerState,
	spaceJson: SpaceJson,
	spaceRoot: string,
): Promise<SpaceWarning[]> {
	const warnings: SpaceWarning[] = [];
	for (const ref of spaceJson.refs) {
		if (!(await state.catalog.has(ref.catalog))) {
			warnings.push({
				kind: 'missing_ref',
				message: `Missing catalog ref ${ref.catalog}`,
				ref: ref.catalog,
			});
		}
	}
	for (const entry of [
		...spaceJson.local.skills,
		...spaceJson.local.hooks,
		...spaceJson.local.tools,
		...spaceJson.local.commands,
	]) {
		const fullPath = join(spaceRoot, entry.path);
		if (!(await fileExists(fullPath))) {
			warnings.push({
				kind: 'missing_local',
				message: `Missing local file ${entry.path}`,
				path: entry.path,
				name: entry.name,
			});
		}
	}
	return warnings;
}

async function readFileContent(path: string): Promise<string> {
	const { readFile } = await import('node:fs/promises');
	return readFile(path, 'utf8');
}

async function statFile(path: string): Promise<{ sizeBytes: number; mtimeMs: number }> {
	const { stat } = await import('node:fs/promises');
	const stats = await stat(path);
	return { sizeBytes: stats.size, mtimeMs: stats.mtimeMs };
}

async function findLastBuiltAt(spaceRoot: string): Promise<number | undefined> {
	const manifestPath = join(spaceRoot, '.asp', 'compiled', '.asp', 'manifest.json');
	const manifest = await readJsonOrNull<{ materializedAt?: number }>(manifestPath);
	return manifest?.materializedAt;
}

function mapResolvedMerge(resolved: import('@lherron/agent-spaces').ResolvedMerge): ResolvedMerge {
	return {
		skills: resolved.skills.map((item) => mapResolvedItem('skill', item)),
		hooks: resolved.hooks.map((item) => mapResolvedItem('hook', item)),
		tools: resolved.tools.map((item) => mapResolvedItem('tool', item)),
		commands: resolved.commands.map((item) => mapResolvedItem('command', item)),
		conflicts: resolved.conflicts.map((conflict) => ({
			kind: conflict.kind,
			name: conflict.name,
			sources: conflict.sources,
			winner: conflict.winner,
		})),
		summary: resolved.summary,
	};
}

type AgentResolvedItem<T> = { source: string; item: T };

function mapResolvedItem(kind: CatalogItemType, item: AgentResolvedItem<any>): ResolvedMergeItem<any> {
	switch (kind) {
		case 'skill': {
			const skill = item.item as import('@lherron/agent-spaces').SpaceSkillCode;
			const mapped: ResolvedSkillItem = {
				kind: 'skill',
				name: skill.name,
				description: skill.description,
				markdown: skill.markdown,
				contentHash: skill.contentHash,
				sourceId: skill.codeId,
			};
			return { source: item.source, item: mapped };
		}
		case 'hook': {
			const hook = item.item as import('@lherron/agent-spaces').SpaceHookCode;
			const mapped: ResolvedHookItem = {
				kind: 'hook',
				name: hook.name,
				events: hook.events,
				typescript: hook.typescript,
				contentHash: hook.contentHash,
				sourceId: hook.codeId,
			};
			return { source: item.source, item: mapped };
		}
		case 'tool': {
			const tool = item.item as import('@lherron/agent-spaces').SpaceToolCode;
			const mapped: ResolvedToolItem = {
				kind: 'tool',
				name: tool.name,
				description: tool.description,
				schema: tool.schema,
				typescript: tool.typescript,
				contentHash: tool.contentHash,
				sourceId: tool.codeId,
			};
			return { source: item.source, item: mapped };
		}
		case 'command': {
			const command = item.item as import('@lherron/agent-spaces').SpaceCommandCode;
			const mapped: ResolvedCommandItem = {
				kind: 'command',
				name: command.name,
				description: command.description,
				allowedTools: command.allowedTools,
				markdown: command.markdown,
				contentHash: command.contentHash,
				sourceId: command.codeId,
			};
			return { source: item.source, item: mapped };
		}
		default:
			throw new Error('Invalid item kind');
	}
}

function mapMaterializeManifest(manifest: import('@lherron/agent-spaces').MaterializeManifest): MaterializeManifest {
	return {
		spaces: manifest.spaces,
		outputDir: manifest.outputDir,
		materializedAt: manifest.materializedAt,
		pluginJson: manifest.pluginJson,
		hooksJson: manifest.hooksJson,
		skills: manifest.skills,
		hooks: manifest.hooks,
		tools: manifest.tools,
		commands: manifest.commands,
		conflicts: manifest.conflicts,
	};
}

async function listCatalog(state: ServerState, type?: CatalogItemType): Promise<CatalogItemSummary[]> {
	const usageMap = await buildCatalogUsage(state.config.spacesDir);
	const summaries: CatalogItemSummary[] = [];

	const pushSummary = (entry: CatalogItemSummary) => {
		entry.usageCount = usageMap.get(`${entry.type}:${entry.id}`) ?? 0;
		summaries.push(entry);
	};

	if (!type || type === 'skill') {
		for (const id of await state.catalog.skills.listSkills()) {
			const meta = await state.catalog.skills.getMeta(id);
			pushSummary({
				id,
				type: 'skill',
				name: meta?.name ?? id,
				description: meta?.description,
				updatedAt: meta?.updatedAt,
				contentHash: meta?.contentHash,
			});
		}
	}

	if (!type || type === 'hook') {
		for (const id of await state.catalog.hooks.listHooks()) {
			const meta = await state.catalog.hooks.getMeta(id);
			pushSummary({
				id,
				type: 'hook',
				name: meta?.name ?? id,
				description: meta?.description,
				updatedAt: meta?.updatedAt,
				contentHash: meta?.contentHash,
			});
		}
	}

	if (!type || type === 'tool') {
		for (const id of await state.catalog.tools.listTools()) {
			const meta = await state.catalog.tools.getMeta(id);
			pushSummary({
				id,
				type: 'tool',
				name: meta?.name ?? id,
				description: meta?.description,
				updatedAt: meta?.updatedAt,
				contentHash: meta?.contentHash,
			});
		}
	}

	if (!type || type === 'command') {
		for (const id of await state.catalog.commands.listCommands()) {
			const meta = await state.catalog.commands.getMeta(id);
			pushSummary({
				id,
				type: 'command',
				name: meta?.name ?? id,
				description: meta?.description,
				updatedAt: meta?.updatedAt,
				contentHash: meta?.contentHash,
			});
		}
	}

	return summaries;
}

async function readCatalogItem(
	state: ServerState,
	type: CatalogItemType,
	id: string,
): Promise<CatalogItemDetail> {
	switch (type) {
		case 'skill': {
			const markdown = await state.catalog.skills.readMarkdown(id);
			const meta = await state.catalog.skills.getMeta(id);
			const resources = await state.catalog.skills.listResources(id);
			return {
				id,
				type,
				name: meta?.name ?? id,
				description: meta?.description,
				markdown,
				contentHash: meta?.contentHash,
				updatedAt: meta?.updatedAt,
				resources,
			};
		}
		case 'hook': {
			const hook = await state.catalog.hooks.readHook(id);
			return {
				id,
				type,
				name: hook.meta.name,
				description: hook.meta.description,
				events: hook.meta.events,
				typescript: hook.typescript,
				contentHash: hook.meta.contentHash,
				updatedAt: hook.meta.updatedAt,
			};
		}
		case 'tool': {
			const tool = await state.catalog.tools.readTool(id);
			return {
				id,
				type,
				name: tool.meta.name,
				description: tool.meta.description,
				schema: tool.meta.schema,
				typescript: tool.typescript,
				contentHash: tool.meta.contentHash,
				updatedAt: tool.meta.updatedAt,
			};
		}
		case 'command': {
			const command = await state.catalog.commands.readCommand(id);
			return {
				id,
				type,
				name: command.meta.name,
				description: command.meta.description,
				allowedTools: command.meta.allowedTools,
				markdown: command.markdown,
				contentHash: command.meta.contentHash,
				updatedAt: command.meta.updatedAt,
			};
		}
		default:
			throw new Error('invalid catalog type');
	}
}

async function writeCatalogItem(
	state: ServerState,
	type: CatalogItemType,
	id: string,
	payload: {
		name: string;
		description?: string;
		markdown?: string;
		typescript?: string;
		schema?: Record<string, unknown>;
		events?: string[];
		allowedTools?: string[];
	},
): Promise<CatalogItemDetail> {
	switch (type) {
		case 'skill': {
			const markdown = payload.markdown ?? skillTemplate(payload.name, payload.description);
			await state.catalog.skills.writeMarkdown(id, markdown, {
				name: payload.name,
				description: payload.description,
			});
			return readCatalogItem(state, type, id);
		}
		case 'hook': {
			const typescript = payload.typescript ?? hookTemplate(payload.name, payload.events ?? ['PreToolUse']);
			const jsdoc = extractJSDocMetadata(typescript);
			await state.catalog.hooks.writeHook({
				hookId: id,
				name: payload.name,
				events: payload.events ?? jsdoc.events ?? [],
				description: payload.description ?? jsdoc.description,
				typescript,
			});
			return readCatalogItem(state, type, id);
		}
		case 'tool': {
			const typescript = payload.typescript ?? toolTemplate(payload.name, payload.description);
			await state.catalog.tools.writeTool({
				toolId: id,
				name: payload.name,
				description: payload.description ?? payload.name,
				schema: payload.schema ?? {},
				typescript,
			});
			return readCatalogItem(state, type, id);
		}
		case 'command': {
			const markdown = payload.markdown ?? commandTemplate(payload.name, payload.description);
			const parsed = parseCommandFrontmatter(markdown);
			await state.catalog.commands.writeCommand({
				commandId: id,
				name: payload.name ?? parsed.frontmatter.name,
				description: payload.description ?? parsed.frontmatter.description,
				markdown,
				allowedTools: payload.allowedTools ?? parsed.frontmatter.allowedTools,
			});
			return readCatalogItem(state, type, id);
		}
		default:
			throw new Error('invalid catalog type');
	}
}

async function deleteCatalogItem(state: ServerState, type: CatalogItemType, id: string): Promise<void> {
	switch (type) {
		case 'skill':
			await state.catalog.skills.removeSkill(id);
			return;
		case 'hook':
			await state.catalog.hooks.removeHook(id);
			return;
		case 'tool':
			await state.catalog.tools.removeTool(id);
			return;
		case 'command':
			await state.catalog.commands.removeCommand(id);
			return;
		default:
			throw new Error('invalid catalog type');
	}
}

async function buildCatalogUsage(spacesDir: string): Promise<Map<string, number>> {
	const usage = new Map<string, number>();
	const dirs = await listSubdirs(spacesDir);
	for (const dir of dirs) {
		const spaceRoot = join(spacesDir, dir);
		const spaceJson = await readJsonOrNull<SpaceJson>(join(spaceRoot, '.asp', 'space.json'));
		if (!spaceJson) continue;
		for (const ref of spaceJson.refs) {
			const { type, id } = parseCatalogRef(ref.catalog);
			const key = `${type}:${id}`;
			usage.set(key, (usage.get(key) ?? 0) + 1);
		}
	}
	return usage;
}

async function promoteLocalToCatalog(
	state: ServerState,
	type: CatalogItemType,
	catalogId: string,
	content: string,
	overwrite: boolean,
	entry: { description?: string; name: string },
): Promise<void> {
	if (!overwrite) {
		const exists = await state.catalog.has(`${type}:${catalogId}`);
		if (exists) throw new Error('catalog item already exists');
	}
	if (type === 'skill') {
		const { frontmatter } = parseSkillFrontmatter(content);
		await state.catalog.skills.writeMarkdown(catalogId, content, {
			name: frontmatter.name ?? entry.name,
			description: frontmatter.description ?? entry.description,
		});
		return;
	}
	if (type === 'hook') {
		const jsdoc = extractJSDocMetadata(content);
		await state.catalog.hooks.writeHook({
			hookId: catalogId,
			name: jsdoc.name ?? entry.name,
			events: jsdoc.events ?? [],
			description: jsdoc.description,
			typescript: content,
		});
		return;
	}
	if (type === 'tool') {
		const jsdoc = extractJSDocMetadata(content);
		await state.catalog.tools.writeTool({
			toolId: catalogId,
			name: jsdoc.name ?? entry.name,
			description: jsdoc.description ?? entry.description ?? entry.name,
			schema: {},
			typescript: content,
		});
		return;
	}
	if (type === 'command') {
		const parsed = parseCommandFrontmatter(content);
		await state.catalog.commands.writeCommand({
			commandId: catalogId,
			name: parsed.frontmatter.name ?? entry.name,
			description: parsed.frontmatter.description ?? entry.description ?? entry.name,
			markdown: content,
			allowedTools: parsed.frontmatter.allowedTools,
		});
		return;
	}
	throw new Error('invalid catalog type');
}

async function injectCatalogItem(
	state: ServerState,
	type: CatalogItemType,
	id: string,
	localName: string,
	spaceRoot: string,
	spaceJson: SpaceJson,
	overwrite: boolean,
): Promise<void> {
	const exists = getLocalEntries(spaceJson, type).some((entry) => entry.name === localName);
	if (exists && !overwrite) throw new Error('local item already exists');

	if (type === 'skill') {
		const markdown = await state.catalog.skills.readMarkdown(id);
		const relDir = join('skills', localName);
		const relPath = join(relDir, 'SKILL.md');
		await ensureDir(join(spaceRoot, relDir));
		await atomicWrite(resolveWithinRoot(spaceRoot, relPath), markdown);
		spaceJson.local.skills.push({ name: localName, path: relPath });
		return;
	}
	if (type === 'hook') {
		const hook = await state.catalog.hooks.readHook(id);
		const relPath = join('hooks', 'src', `${localName}.ts`);
		await ensureDir(join(spaceRoot, 'hooks', 'src'));
		await atomicWrite(resolveWithinRoot(spaceRoot, relPath), hook.typescript);
		spaceJson.local.hooks.push({ name: localName, path: relPath, events: hook.meta.events });
		return;
	}
	if (type === 'tool') {
		const tool = await state.catalog.tools.readTool(id);
		const relPath = join('tools', 'src', `${localName}.ts`);
		await ensureDir(join(spaceRoot, 'tools', 'src'));
		await atomicWrite(resolveWithinRoot(spaceRoot, relPath), tool.typescript);
		spaceJson.local.tools.push({ name: localName, path: relPath, description: tool.meta.description });
		return;
	}
	if (type === 'command') {
		const command = await state.catalog.commands.readCommand(id);
		const relPath = join('commands', `${localName}.md`);
		await ensureDir(join(spaceRoot, 'commands'));
		await atomicWrite(resolveWithinRoot(spaceRoot, relPath), command.markdown);
		spaceJson.local.commands.push({ name: localName, path: relPath, description: command.meta.description });
		return;
	}
	throw new Error('invalid catalog type');
}

function resolveSpaceOutputDir(
	config: SpacesApiRuntimeConfig,
	outputDir: string | undefined,
	spaceRoot: string,
): string {
	if (!outputDir) {
		return join(spaceRoot, 'dist');
	}
	const resolved = resolve(outputDir);
	assertWithinRoots(resolved, [config.tempDir, config.spacesDir]);
	return resolved;
}

function resolveComposeOutputDir(
	config: SpacesApiRuntimeConfig,
	outputDir: string | undefined,
	name: string,
): string {
	if (!outputDir) {
		const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '-');
		return join(config.tempDir, `merged-${safeName}-${randomUUID().slice(0, 8)}`);
	}
	const resolved = resolve(outputDir);
	assertWithinRoots(resolved, [config.tempDir, config.spacesDir]);
	return resolved;
}

function resolveArchiveOutput(config: SpacesApiRuntimeConfig, outputPath: string | undefined, spaceName: string): string {
	if (!outputPath) {
		return join(config.tempDir, `${spaceName}.aspk`);
	}
	const resolved = resolve(outputPath);
	assertWithinRoots(resolved, [config.tempDir]);
	return resolved;
}

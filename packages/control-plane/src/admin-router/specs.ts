import {
	ApplyMutationsRequestSchema,
	CreateSpecRequestSchema,
	UpdateSpecRequestSchema,
	applyMutations,
	specToMarkdown,
} from '@lherron/shared';
import type { Router } from 'express';
import { SpecRevisionConflictError, SpecSlugConflictError } from '../repository-interfaces.js';
import { type AdminRouterDeps, handleValidationError, log } from './shared.js';

/**
 * Register admin routes for spec document management.
 *
 * Routes:
 * - GET /projects/:projectId/specs - List specs (manifest only)
 * - POST /projects/:projectId/specs - Create new spec
 * - GET /projects/:projectId/specs/:specSlug - Get full spec by slug
 * - PUT /projects/:projectId/specs/:specSlug - Update spec (with optimistic concurrency)
 * - DELETE /projects/:projectId/specs/:specSlug - Delete spec
 * - PATCH /projects/:projectId/specs/:specSlug/mutations - Apply mutations (with optimistic concurrency)
 * - GET /projects/:projectId/specs/:specSlug/markdown - Get spec as markdown
 */
export function registerAdminSpecsRoutes(router: Router, deps: AdminRouterDeps): void {
	// List specs for a project (returns manifests only)
	router.get('/projects/:projectId/specs', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const specs = deps.specsRepo.listSpecs(projectId);
		return res.json({ specs });
	});

	// Create a new spec
	router.post('/projects/:projectId/specs', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = CreateSpecRequestSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { title, slug, version, overview, sections, sessionId } = parseResult.data;
		const actor = req.headers['x-wrkq-actor'] as string | undefined;

		try {
			const spec = deps.specsRepo.createSpec({
				projectId,
				title,
				slug,
				version,
				overview,
				sections: sections?.map((s, idx) => ({
					id: s.id ?? crypto.randomUUID(),
					kind: s.kind,
					label: s.label,
					order: s.order ?? idx,
					items:
						s.items?.map((item, itemIdx) => ({
							id: item.id ?? crypto.randomUUID(),
							summary: item.summary,
							body: item.body,
							status: item.status ?? 'draft',
							order: item.order ?? itemIdx,
						})) ?? [],
				})),
				sessionId,
				createdBy: actor,
			});

			log.info('admin.specs.created', {
				message: 'Created spec',
				data: { projectId, slug: spec.slug, title: spec.title },
			});

			return res.status(201).json({ spec });
		} catch (error) {
			if (error instanceof SpecSlugConflictError) {
				return res.status(409).json({
					error: 'Spec with this slug already exists',
					slug: error.slug,
				});
			}
			log.error('admin.specs.create.failed', {
				message: 'Failed to create spec',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, title },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create spec',
			});
		}
	});

	// Get a spec by slug
	router.get('/projects/:projectId/specs/:specSlug', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId, specSlug } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const spec = deps.specsRepo.getSpec(projectId, specSlug);
		if (!spec) {
			return res.status(404).json({ error: 'Spec not found' });
		}

		// Set ETag header for optimistic concurrency
		res.setHeader('ETag', `"${spec.rev}"`);
		return res.json({ spec });
	});

	// Update a spec (requires If-Match header for optimistic concurrency)
	router.put('/projects/:projectId/specs/:specSlug', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId, specSlug } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		// Require If-Match header for optimistic concurrency
		const ifMatch = req.headers['if-match'];
		if (!ifMatch) {
			return res.status(400).json({
				error: 'If-Match header is required for updates',
				hint: 'Include the ETag from the GET response in the If-Match header',
			});
		}

		// Parse expected revision from If-Match header (format: "123" or 123)
		const expectedRevStr = ifMatch.toString().replace(/^"|"$/g, '');
		const expectedRev = Number.parseInt(expectedRevStr, 10);
		if (Number.isNaN(expectedRev)) {
			return res.status(400).json({
				error: 'Invalid If-Match header format',
				hint: 'If-Match should contain the revision number from the ETag',
			});
		}

		const parseResult = UpdateSpecRequestSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { title, version, overview, sections, sessionId } = parseResult.data;
		const actor = req.headers['x-wrkq-actor'] as string | undefined;

		try {
			const spec = deps.specsRepo.updateSpec(projectId, specSlug, expectedRev, {
				title,
				version,
				overview,
				sections,
				sessionId,
				updatedBy: actor,
			});

			log.info('admin.specs.updated', {
				message: 'Updated spec',
				data: { projectId, slug: specSlug, rev: spec.rev },
			});

			// Set new ETag header
			res.setHeader('ETag', `"${spec.rev}"`);
			return res.json({ spec });
		} catch (error) {
			if (error instanceof SpecRevisionConflictError) {
				return res.status(409).json({
					error: 'Spec has been modified since you last fetched it',
					currentRev: error.currentRev,
					providedRev: error.providedRev,
				});
			}
			if (error instanceof Error && error.message.includes('not found')) {
				return res.status(404).json({ error: 'Spec not found' });
			}
			log.error('admin.specs.update.failed', {
				message: 'Failed to update spec',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, specSlug, expectedRev },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update spec',
			});
		}
	});

	// Delete a spec
	router.delete('/projects/:projectId/specs/:specSlug', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId, specSlug } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const deleted = deps.specsRepo.deleteSpec(projectId, specSlug);
		if (!deleted) {
			return res.status(404).json({ error: 'Spec not found' });
		}

		log.info('admin.specs.deleted', {
			message: 'Deleted spec',
			data: { projectId, slug: specSlug },
		});

		return res.status(204).send();
	});

	// Apply mutations to a spec (requires If-Match header for optimistic concurrency)
	router.patch('/projects/:projectId/specs/:specSlug/mutations', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId, specSlug } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		// Require If-Match header for optimistic concurrency
		const ifMatch = req.headers['if-match'];
		if (!ifMatch) {
			return res.status(400).json({
				error: 'If-Match header is required for mutations',
				hint: 'Include the ETag from the GET response in the If-Match header',
			});
		}

		// Parse expected revision from If-Match header (format: "123" or 123)
		const expectedRevStr = ifMatch.toString().replace(/^"|"$/g, '');
		const expectedRev = Number.parseInt(expectedRevStr, 10);
		if (Number.isNaN(expectedRev)) {
			return res.status(400).json({
				error: 'Invalid If-Match header format',
				hint: 'If-Match should contain the revision number from the ETag',
			});
		}

		const parseResult = ApplyMutationsRequestSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { mutations } = parseResult.data;
		const actor = req.headers['x-wrkq-actor'] as string | undefined;

		try {
			// Get current spec
			const currentSpec = deps.specsRepo.getSpec(projectId, specSlug);
			if (!currentSpec) {
				return res.status(404).json({ error: 'Spec not found' });
			}

			// Apply mutations
			const mutatedSpec = applyMutations(currentSpec, mutations);

			// Save with concurrency check
			const spec = deps.specsRepo.updateSpec(projectId, specSlug, expectedRev, {
				title: mutatedSpec.title,
				version: mutatedSpec.version,
				overview: mutatedSpec.overview,
				sections: mutatedSpec.sections,
				updatedBy: actor,
			});

			log.info('admin.specs.mutations.applied', {
				message: 'Applied mutations to spec',
				data: { projectId, slug: specSlug, rev: spec.rev, mutationCount: mutations.length },
			});

			// Set new ETag header
			res.setHeader('ETag', `"${spec.rev}"`);
			return res.json({ spec });
		} catch (error) {
			if (error instanceof SpecRevisionConflictError) {
				return res.status(409).json({
					error: 'Spec has been modified since you last fetched it',
					currentRev: error.currentRev,
					providedRev: error.providedRev,
				});
			}
			log.error('admin.specs.mutations.failed', {
				message: 'Failed to apply mutations',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, specSlug, expectedRev, mutationCount: mutations.length },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to apply mutations',
			});
		}
	});

	// Get spec as markdown
	router.get('/projects/:projectId/specs/:specSlug/markdown', (req, res) => {
		if (!deps.specsRepo) {
			return res.status(503).json({ error: 'Specs storage not available' });
		}

		const { projectId, specSlug } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const spec = deps.specsRepo.getSpec(projectId, specSlug);
		if (!spec) {
			return res.status(404).json({ error: 'Spec not found' });
		}

		const markdown = specToMarkdown(spec);

		// Check Accept header to determine response format
		const accept = req.headers.accept || '';
		if (accept.includes('text/markdown') || accept.includes('text/plain')) {
			res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
			res.setHeader('ETag', `"${spec.rev}"`);
			return res.send(markdown);
		}

		// Default: return JSON with markdown field
		res.setHeader('ETag', `"${spec.rev}"`);
		return res.json({ markdown, rev: spec.rev, slug: spec.slug, title: spec.title });
	});
}

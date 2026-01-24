import { z } from 'zod';

// ============================================================================
// ENUMS
// ============================================================================

/**
 * Section kinds for spec documents.
 * These define the semantic meaning of each section.
 */
export const SpecSectionKindSchema = z.enum([
	'goals',
	'non-goals',
	'features',
	'constraints',
	'open-questions',
	'data-models',
	'integrations',
	'dependencies',
	'risks',
	'testing',
]);
export type SpecSectionKind = z.infer<typeof SpecSectionKindSchema>;

/**
 * Item status within a spec section.
 */
export const SpecItemStatusSchema = z.enum(['draft', 'approved', 'deferred']);
export type SpecItemStatus = z.infer<typeof SpecItemStatusSchema>;

// ============================================================================
// SPEC ITEM SCHEMAS
// ============================================================================

/**
 * A single item within a spec section.
 */
export const SpecItemSchema = z.object({
	id: z.string(),
	summary: z.string(),
	body: z.string().optional(),
	status: SpecItemStatusSchema,
	order: z.number().int().nonnegative(),
});
export type SpecItem = z.infer<typeof SpecItemSchema>;

/**
 * Input for creating a new spec item.
 */
export const CreateSpecItemSchema = z.object({
	id: z.string().optional(),
	summary: z.string().min(1),
	body: z.string().optional(),
	status: SpecItemStatusSchema.optional(),
	order: z.number().int().nonnegative().optional(),
});
export type CreateSpecItem = z.infer<typeof CreateSpecItemSchema>;

// ============================================================================
// SPEC SECTION SCHEMAS
// ============================================================================

/**
 * A section within a spec document.
 */
export const SpecSectionSchema = z.object({
	id: z.string(),
	kind: SpecSectionKindSchema,
	label: z.string(),
	order: z.number().int().nonnegative(),
	items: z.array(SpecItemSchema),
});
export type SpecSection = z.infer<typeof SpecSectionSchema>;

/**
 * Input for creating a new spec section.
 */
export const CreateSpecSectionSchema = z.object({
	id: z.string().optional(),
	kind: SpecSectionKindSchema,
	label: z.string().min(1),
	order: z.number().int().nonnegative().optional(),
	items: z.array(CreateSpecItemSchema).optional(),
});
export type CreateSpecSection = z.infer<typeof CreateSpecSectionSchema>;

// ============================================================================
// SPEC METADATA SCHEMAS
// ============================================================================

/**
 * Metadata for a spec document.
 */
export const SpecMetadataSchema = z.object({
	projectId: z.string(),
	sessionId: z.string().optional(),
	createdAt: z.number(),
	updatedAt: z.number(),
	createdBy: z.string().optional(),
	updatedBy: z.string().optional(),
});
export type SpecMetadata = z.infer<typeof SpecMetadataSchema>;

// ============================================================================
// SPEC DOCUMENT SCHEMAS
// ============================================================================

/**
 * Full spec document with all fields.
 */
export const SpecDocumentSchema = z.object({
	schemaVersion: z.literal(1),
	id: z.string(),
	slug: z.string(),
	title: z.string(),
	version: z.string(),
	rev: z.number().int().nonnegative(),
	overview: z.string(),
	sections: z.array(SpecSectionSchema),
	metadata: SpecMetadataSchema,
});
export type SpecDocument = z.infer<typeof SpecDocumentSchema>;

/**
 * Manifest entry for listing specs (lightweight summary).
 */
export const SpecManifestSchema = z.object({
	id: z.string(),
	slug: z.string(),
	title: z.string(),
	version: z.string(),
	rev: z.number().int().nonnegative(),
	updatedAt: z.number(),
	createdAt: z.number(),
});
export type SpecManifest = z.infer<typeof SpecManifestSchema>;

// ============================================================================
// API REQUEST/RESPONSE SCHEMAS
// ============================================================================

/**
 * Request body for creating a new spec.
 */
export const CreateSpecRequestSchema = z.object({
	title: z.string().min(1),
	slug: z.string().optional(),
	version: z.string().optional(),
	overview: z.string().optional(),
	sections: z.array(CreateSpecSectionSchema).optional(),
	sessionId: z.string().optional(),
});
export type CreateSpecRequest = z.infer<typeof CreateSpecRequestSchema>;

/**
 * Request body for updating an existing spec.
 */
export const UpdateSpecRequestSchema = z.object({
	title: z.string().min(1).optional(),
	version: z.string().optional(),
	overview: z.string().optional(),
	sections: z.array(SpecSectionSchema).optional(),
	sessionId: z.string().optional(),
});
export type UpdateSpecRequest = z.infer<typeof UpdateSpecRequestSchema>;

/**
 * Response for listing specs.
 */
export const SpecListResponseSchema = z.object({
	specs: z.array(SpecManifestSchema),
});
export type SpecListResponse = z.infer<typeof SpecListResponseSchema>;

/**
 * Response for getting a single spec.
 */
export const SpecDetailResponseSchema = z.object({
	spec: SpecDocumentSchema,
});
export type SpecDetailResponse = z.infer<typeof SpecDetailResponseSchema>;

/**
 * Error response for revision conflicts.
 */
export const SpecConflictResponseSchema = z.object({
	error: z.string(),
	currentRev: z.number(),
	providedRev: z.number(),
});
export type SpecConflictResponse = z.infer<typeof SpecConflictResponseSchema>;

// ============================================================================
// MUTATION SCHEMAS (Agent Protocol)
// ============================================================================

/**
 * Add a new item to a section.
 */
export const AddItemMutationSchema = z.object({
	type: z.literal('add_item'),
	section: SpecSectionKindSchema,
	summary: z.string().min(1),
	body: z.string().optional(),
	status: SpecItemStatusSchema.optional(),
});
export type AddItemMutation = z.infer<typeof AddItemMutationSchema>;

/**
 * Update an existing item.
 */
export const UpdateItemMutationSchema = z.object({
	type: z.literal('update_item'),
	itemId: z.string(),
	summary: z.string().optional(),
	body: z.string().optional(),
	status: SpecItemStatusSchema.optional(),
});
export type UpdateItemMutation = z.infer<typeof UpdateItemMutationSchema>;

/**
 * Delete an item.
 */
export const DeleteItemMutationSchema = z.object({
	type: z.literal('delete_item'),
	itemId: z.string(),
});
export type DeleteItemMutation = z.infer<typeof DeleteItemMutationSchema>;

/**
 * Update the overview section.
 */
export const UpdateOverviewMutationSchema = z.object({
	type: z.literal('update_overview'),
	overview: z.string(),
});
export type UpdateOverviewMutation = z.infer<typeof UpdateOverviewMutationSchema>;

/**
 * Set the document title.
 */
export const SetTitleMutationSchema = z.object({
	type: z.literal('set_title'),
	title: z.string().min(1),
});
export type SetTitleMutation = z.infer<typeof SetTitleMutationSchema>;

/**
 * Union of all mutation types.
 */
export const SpecMutationSchema = z.discriminatedUnion('type', [
	AddItemMutationSchema,
	UpdateItemMutationSchema,
	DeleteItemMutationSchema,
	UpdateOverviewMutationSchema,
	SetTitleMutationSchema,
]);
export type SpecMutation = z.infer<typeof SpecMutationSchema>;

/**
 * Request body for applying mutations.
 */
export const ApplyMutationsRequestSchema = z.object({
	mutations: z.array(SpecMutationSchema).min(1),
});
export type ApplyMutationsRequest = z.infer<typeof ApplyMutationsRequestSchema>;

// ============================================================================
// SECTION ID PREFIXES
// ============================================================================

/**
 * ID prefix mapping by section kind.
 */
export const SPEC_SECTION_ID_PREFIX: Record<SpecSectionKind, string> = {
	goals: 'G',
	'non-goals': 'NG',
	features: 'F',
	constraints: 'C',
	'open-questions': 'Q',
	'data-models': 'D',
	integrations: 'I',
	dependencies: 'DEP',
	risks: 'R',
	testing: 'T',
};

/**
 * Default sections for a new spec document.
 */
export const DEFAULT_SPEC_SECTIONS: Array<{ kind: SpecSectionKind; label: string }> = [
	{ kind: 'goals', label: 'Goals' },
	{ kind: 'non-goals', label: 'Non-goals' },
	{ kind: 'features', label: 'Features' },
	{ kind: 'constraints', label: 'Constraints' },
	{ kind: 'open-questions', label: 'Open Questions' },
];

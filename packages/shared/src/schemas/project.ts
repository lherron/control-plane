/**
 * Zod schemas for ProjectConfig JSON columns.
 *
 * These validate the canonical (stored) shape of each JSON field
 * in the projects table. Used on the DB-read path to catch corruption.
 */
import { z } from 'zod';

export const PermissionPolicySchema = z.object({
	alwaysAllowTools: z.array(z.string()).optional(),
});

import { join } from 'node:path';
import { fileExists } from '@lherron/agent-spaces';
import type { Catalog, SpaceJson } from '@lherron/agent-spaces';
import type { IntegrityIssue, IntegrityResult } from '@lherron/spaces-shared';

export async function checkSpaceIntegrity(
	spaceName: string,
	spaceJson: SpaceJson,
	spaceRoot: string,
	catalog: Catalog,
): Promise<IntegrityResult> {
	const issues: IntegrityIssue[] = [];

	const refSet = new Set<string>();
	for (const ref of spaceJson.refs) {
		if (refSet.has(ref.catalog)) {
			issues.push({
				kind: 'duplicate',
				message: `Duplicate ref ${ref.catalog}`,
				ref: ref.catalog,
			});
		} else {
			refSet.add(ref.catalog);
		}
		if (!(await catalog.has(ref.catalog))) {
			issues.push({
				kind: 'missing_ref',
				message: `Missing catalog ref ${ref.catalog}`,
				ref: ref.catalog,
			});
		}
	}

	const localNames = new Set<string>();
	const localEntries = [
		...spaceJson.local.skills.map((entry) => ({ name: entry.name, path: entry.path })),
		...spaceJson.local.hooks.map((entry) => ({ name: entry.name, path: entry.path })),
		...spaceJson.local.tools.map((entry) => ({ name: entry.name, path: entry.path })),
		...spaceJson.local.commands.map((entry) => ({ name: entry.name, path: entry.path })),
	];

	for (const entry of localEntries) {
		if (localNames.has(entry.name)) {
			issues.push({
				kind: 'duplicate',
				message: `Duplicate local item ${entry.name}`,
				name: entry.name,
			});
		} else {
			localNames.add(entry.name);
		}
		const fullPath = join(spaceRoot, entry.path);
		if (!(await fileExists(fullPath))) {
			issues.push({
				kind: 'missing_local',
				message: `Missing local file ${entry.path}`,
				path: entry.path,
				name: entry.name,
			});
		}
	}

	return {
		space: spaceName,
		issues,
		ok: issues.length === 0,
	};
}

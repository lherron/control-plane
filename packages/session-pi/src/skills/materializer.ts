import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Skill } from '@mariozechner/pi-coding-agent';
import type { ProjectSkillCode } from '@lherron/shared';

function slugify(input: string): string {
	return input
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/-{2,}/g, '-');
}

export async function materializeSkills(
	projectId: string,
	skills: ProjectSkillCode[],
	stateDir: string,
): Promise<Skill[]> {
	const result: Skill[] = [];
	const baseDir = join(stateDir, 'projects', projectId, 'skills');

	for (const skill of skills.filter((entry) => entry.enabled)) {
		const safeName = slugify(skill.name || `skill-${skill.codeId}`) || `skill-${skill.codeId}`;
		const skillDir = join(baseDir, safeName);
		const skillPath = join(skillDir, 'SKILL.md');
		await rm(skillDir, { recursive: true, force: true });
		await mkdir(skillDir, { recursive: true });
		if (skill.skillId) {
			const catalogDir = join(stateDir, 'skills', skill.skillId);
			await copyDir(catalogDir, skillDir);
		} else {
			await writeFile(skillPath, skill.markdown, 'utf8');
		}
		result.push({
			name: skill.name,
			description: skill.description,
			filePath: skillPath,
			baseDir: skillDir,
			source: 'rex-project',
		});
	}

	return result;
}

async function copyDir(source: string, dest: string): Promise<void> {
	const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const src = join(source, entry.name);
		const dst = join(dest, entry.name);
		if (entry.isDirectory()) {
			await mkdir(dst, { recursive: true });
			await copyDir(src, dst);
		} else if (entry.isFile()) {
			await mkdir(dest, { recursive: true });
			await copyFile(src, dst);
		}
	}
}

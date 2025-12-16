import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ProjectConfig, paths } from '@rex/shared';

interface RemoveOptions {
	keepHooks?: boolean;
}

export async function removeProject(projectId: string, options: RemoveOptions): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	const projectsPath = paths.projectsJson();

	if (!existsSync(projectsPath)) {
		console.error('No projects registered');
		process.exit(1);
	}

	const projects = JSON.parse(readFileSync(projectsPath, 'utf-8')) as {
		channels: Record<string, ProjectConfig>;
		projects: Record<string, ProjectConfig>;
	};

	const project = projects.projects[projectId];
	if (!project) {
		console.error(`Project not found: ${projectId}`);
		process.exit(1);
	}

	// Remove from mappings
	delete projects.channels[project.channelId];
	delete projects.projects[projectId];

	writeFileSync(projectsPath, JSON.stringify(projects, null, 2));

	// Optionally remove hooks from project
	if (!options.keepHooks) {
		const settingsPath = join(project.projectPath, '.claude', 'settings.json');
		if (existsSync(settingsPath)) {
			try {
				const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
				settings.hooks = undefined;
				writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
				console.log(`Removed hooks from ${settingsPath}`);
			} catch {
				console.warn('Could not remove hooks from project settings');
			}
		}
	}

	console.log(`Removed project: ${projectId}`);
	console.log(`  Path: ${project.projectPath}`);
	console.log('  Note: tmux session and Discord channel not deleted');
}

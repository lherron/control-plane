import { existsSync, readFileSync } from 'node:fs';
import { type ProjectConfig, paths } from '@rex/shared';

export async function listProjects(): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	const projectsPath = paths.projectsJson();

	if (!existsSync(projectsPath)) {
		console.log('No projects registered');
		return;
	}

	const projects = JSON.parse(readFileSync(projectsPath, 'utf-8')) as {
		projects: Record<string, ProjectConfig>;
	};

	const projectList = Object.values(projects.projects);

	if (projectList.length === 0) {
		console.log('No projects registered');
		return;
	}

	console.log('Registered projects:\n');

	for (const project of projectList) {
		console.log(`  ${project.projectId}`);
		console.log(`    Path:    ${project.projectPath}`);
		console.log(`    Channel: ${project.channelId}`);
		console.log(`    tmux:    ${project.tmuxSession}`);
		console.log(`    Added:   ${project.createdAt}`);
		console.log('');
	}
}

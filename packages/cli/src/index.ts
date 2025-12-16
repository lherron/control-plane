#!/usr/bin/env node
import { Command } from 'commander';
import { addProject } from './add-project.js';
import { listProjects } from './list.js';
import { removeProject } from './remove-project.js';
import { startCommand } from './start.js';

const program = new Command();

program.name('rex').description('Rex - Discord to Claude Code bridge').version('0.1.0');

program
	.command('add-project <path>')
	.description('Register a project directory with Rex')
	.option('-c, --channel <id>', 'Discord channel ID (creates new if not specified)')
	.option('-n, --name <name>', 'Project name (defaults to directory name)')
	.action(addProject);

program
	.command('remove-project <projectId>')
	.description('Unregister a project from Rex')
	.option('--keep-hooks', 'Keep hooks in project .claude/settings.json')
	.action(removeProject);

program.command('list').description('List all registered projects').action(listProjects);

program.command('start').description('Start the Rex bot').action(startCommand);

program.parse();

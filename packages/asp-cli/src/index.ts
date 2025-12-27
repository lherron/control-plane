#!/usr/bin/env node

/**
 * asp - CLI for managing agent spaces
 */

import { Command } from 'commander';
import { initCommand } from './commands/init.js';
import { useCommand } from './commands/use.js';
import { dropCommand } from './commands/drop.js';
import { listCommand } from './commands/list.js';
import { spacesCommand } from './commands/spaces.js';
import { catalogCommand } from './commands/catalog.js';
import { buildCommand } from './commands/build.js';
import { resolveCommand } from './commands/resolve.js';
import { runCommand } from './commands/run.js';
import { packCommand } from './commands/pack.js';
import { unpackCommand } from './commands/unpack.js';

const program = new Command();

program
	.name('asp')
	.description('Manage agent spaces - composable expertise modules for Claude Code')
	.version('0.1.0');

// Space management
program.addCommand(initCommand);
program.addCommand(useCommand);
program.addCommand(dropCommand);
program.addCommand(listCommand);
program.addCommand(spacesCommand);

// Catalog management
program.addCommand(catalogCommand);

// Build and run
program.addCommand(buildCommand);
program.addCommand(resolveCommand);
program.addCommand(runCommand);

// Archive
program.addCommand(packCommand);
program.addCommand(unpackCommand);

program.parse();

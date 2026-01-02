#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = os.homedir();
const projectsPath = path.join(home, '.rex', 'state', 'projects.json');
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const usageSrc = path.resolve(scriptDir, '..', '..', 'wrkq', 'WRKQ-USAGE.md');

if (!fs.existsSync(projectsPath)) {
	console.error(`projects.json not found: ${projectsPath}`);
	process.exit(1);
}

if (!fs.existsSync(usageSrc)) {
	console.error(`WRKQ-USAGE.md not found: ${usageSrc}`);
	process.exit(1);
}

const raw = fs.readFileSync(projectsPath, 'utf8');
const data = JSON.parse(raw);
const projects = data?.projects ?? {};
const rootDirs = new Set();

for (const key of Object.keys(projects)) {
	const root = projects[key]?.rootDir;
	if (root) rootDirs.add(root);
}

const results = [];
for (const root of rootDirs) {
	const dest = path.join(root, 'WRKQ-USAGE.md');
	try {
		fs.mkdirSync(root, { recursive: true });
		fs.copyFileSync(usageSrc, dest);
		results.push({ root, dest, ok: true });
	} catch (err) {
		results.push({ root, dest, ok: false, err: String(err) });
	}
}

const ok = results.filter((r) => r.ok);
const failed = results.filter((r) => !r.ok);

console.log(`updated ${ok.length} project(s)`);
if (failed.length) {
	console.log('failed:');
	for (const f of failed) {
		console.log(`- ${f.root}: ${f.err}`);
	}
	process.exit(1);
}

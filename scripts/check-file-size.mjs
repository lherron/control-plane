import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const limits = [
	{ path: 'packages/control-plane/src/wrkq-router.ts', maxLines: 300 },
	{ path: 'packages/control-plane/src/admin-router.ts', maxLines: 300 },
	{ path: 'packages/gateway-discord/src/index.ts', maxLines: 200 },
	{ path: 'packages/admin-ui/src/views/ProjectDetail.tsx', maxLines: 400 },
	{ path: 'packages/admin-ui/src/views/SessionDetail.tsx', maxLines: 400 },
];

let failed = false;

for (const { path, maxLines } of limits) {
	const absolutePath = resolve(path);
	const contents = await readFile(absolutePath, 'utf8');
	const lineCount = contents.trimEnd().split('\n').length;
	if (lineCount > maxLines) {
		failed = true;
		console.error(`File size check failed: ${path} has ${lineCount} lines (max ${maxLines}).`);
	}
}

if (failed) {
	process.exit(1);
}

import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Claim structure returned by the API
 */
interface Claim {
	path: string;
	scope: 'file' | 'directory';
	agentId: string;
	acquiredAt: number;
	expiresAt: number;
	ttl: number;
	note?: string;
	[key: string]: unknown;
}

/**
 * Response from claim acquire endpoint
 */
interface AcquireClaimResponse {
	success: boolean;
	claim: Claim;
	message?: string;
	[key: string]: unknown;
}

/**
 * Response from claim release endpoint
 */
interface ReleaseClaimResponse {
	success: boolean;
	message?: string;
	[key: string]: unknown;
}

/**
 * Response from claim list endpoint
 */
interface ListClaimsResponse {
	claims: Claim[];
	channel: string;
	count: number;
	[key: string]: unknown;
}

/**
 * Poll for claim acquisition with retry logic
 */
async function pollClaimAcquisition(
	projectId: string,
	path: string,
	scope: 'file' | 'directory',
	ttl: number,
	note: string | undefined,
	globalOpts: GlobalOptions,
	maxAttempts = 30,
): Promise<AcquireClaimResponse> {
	const pollInterval = 1000; // 1 second
	let attempts = 0;

	while (attempts < maxAttempts) {
		attempts++;

		try {
			// Attempt to acquire the claim
			const response = await fetchJson<AcquireClaimResponse>(
				`/admin/projects/${encodeURIComponent(projectId)}/agentchat/claims`,
				{
					method: 'POST',
					body: {
						path,
						scope,
						agentId: globalOpts.actor || 'hannibal',
						ttl: ttl * 1000, // Convert seconds to milliseconds
						note,
						force: false,
					},
					globalOpts,
				},
			);

			// If successful, return immediately
			if (response.success) {
				return response;
			}
		} catch (error: unknown) {
			// If this is not the last attempt, wait and retry
			if (attempts < maxAttempts) {
				await new Promise((resolve) => setTimeout(resolve, pollInterval));
				continue;
			}

			// On last attempt, throw the error
			throw error;
		}

		// Wait before next attempt
		await new Promise((resolve) => setTimeout(resolve, pollInterval));
	}

	// Max attempts reached without success
	throw new Error(`Failed to acquire claim after ${maxAttempts} attempts (timeout)`);
}

/**
 * Creates the claim command group with all subcommands
 */
export function createClaimCommand(): Command {
	const claim = new Command('claim');
	claim.description('Manage coordination claims (file/directory locks)');

	// ateam claim acquire
	claim
		.command('acquire')
		.description('Acquire a claim (coordination primitive for file/directory locks)')
		.requiredOption('--key <path>', 'Path/key to claim (e.g., "repo:rex:/src/foo")')
		.requiredOption('--reason <text>', 'Reason for acquiring the claim')
		.requiredOption('--ttl <seconds>', 'Time-to-live in seconds')
		.option('--wait', 'Wait until acquired or timeout')
		.option('--scope <scope>', 'Scope: file|directory', 'file')
		.option('--force', 'Force acquire (releases existing)')
		.action(async function (
			this: Command,
			options: {
				key: string;
				reason: string;
				ttl: string;
				wait?: boolean;
				scope: string;
				force?: boolean;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Parse and validate TTL
				const ttl = Number.parseInt(options.ttl, 10);
				if (Number.isNaN(ttl) || ttl <= 0) {
					throw new Error('Invalid TTL value (must be > 0)');
				}

				// Validate scope
				if (options.scope !== 'file' && options.scope !== 'directory') {
					throw new Error('Invalid scope (must be "file" or "directory")');
				}

				// If --wait is specified, use polling logic
				if (options.wait) {
					const response = await pollClaimAcquisition(
						projectId,
						options.key,
						options.scope as 'file' | 'directory',
						ttl,
						options.reason,
						globalOpts,
					);

					console.log(formatOutput(response, globalOpts.format));
				} else {
					// Make single request to acquire claim
					const response = await fetchJson<AcquireClaimResponse>(
						`/admin/projects/${encodeURIComponent(projectId)}/agentchat/claims`,
						{
							method: 'POST',
							body: {
								path: options.key,
								scope: options.scope,
								agentId: globalOpts.actor || 'hannibal',
								ttl: ttl * 1000, // Convert seconds to milliseconds
								note: options.reason,
								force: options.force || false,
							},
							globalOpts,
						},
					);

					console.log(formatOutput(response, globalOpts.format));
				}
			} catch (error: unknown) {
				console.error(
					`Error acquiring claim: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam claim release
	claim
		.command('release')
		.description('Release a claim')
		.requiredOption('--key <path>', 'Path/key to release')
		.action(async function (
			this: Command,
			options: {
				key: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Make request to release claim
				const response = await fetchJson<ReleaseClaimResponse>(
					`/admin/projects/${encodeURIComponent(projectId)}/agentchat/claims`,
					{
						method: 'DELETE',
						query: {
							path: options.key,
						},
						globalOpts,
					},
				);

				console.log(formatOutput(response, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error releasing claim: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam claim list
	claim
		.command('list')
		.description('List active claims (expired claims are filtered out by server)')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Make request to list claims
				const response = await fetchJson<ListClaimsResponse>(
					`/admin/projects/${encodeURIComponent(projectId)}/agentchat/claims`,
					{
						globalOpts,
					},
				);

				console.log(formatOutput(response, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error listing claims: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return claim;
}

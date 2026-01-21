/**
 * Channel canonicalization utility for agentchat.
 *
 * Channels in agentchat are derived from project IDs. This utility
 * ensures consistent channel naming by replacing invalid characters
 * with underscores.
 *
 * Valid charset: [a-zA-Z0-9._-]
 * All other characters are replaced with underscore.
 *
 * See specs/agentchat-cp-integration.md section 4.2 for specification.
 */

/**
 * Regular expression matching invalid channel characters (with global flag for replace).
 * Valid characters are: a-z, A-Z, 0-9, period, underscore, hyphen.
 */
const INVALID_CHANNEL_CHARS = /[^a-zA-Z0-9._-]/g;

/**
 * Regular expression matching valid channel names (no global flag for test).
 * A valid channel contains only: a-z, A-Z, 0-9, period, underscore, hyphen.
 */
const VALID_CHANNEL_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Canonicalize a project ID into a valid channel name.
 *
 * The canonical form must be stable across restarts and deterministic
 * for any given input.
 *
 * @param projectId - The project identifier to canonicalize
 * @returns The canonical channel name
 *
 * @example
 * canonicalProjectChannel('my-project') // => 'my-project'
 * canonicalProjectChannel('my project') // => 'my_project'
 * canonicalProjectChannel('my/project') // => 'my_project'
 * canonicalProjectChannel('my:project@123') // => 'my_project_123'
 */
export function canonicalProjectChannel(projectId: string): string {
	if (!projectId) {
		throw new Error('projectId cannot be empty');
	}
	return projectId.replace(INVALID_CHANNEL_CHARS, '_');
}

/**
 * Check if a string is a valid channel name.
 *
 * @param channel - The channel name to validate
 * @returns True if the channel name contains only valid characters
 */
export function isValidChannelName(channel: string): boolean {
	if (!channel) {
		return false;
	}
	return VALID_CHANNEL_PATTERN.test(channel);
}

/**
 * Build an agent target string from project ID and member ID.
 *
 * The target format is "{projectId}/{memberId}" as specified in the spec.
 *
 * @param projectId - The project identifier
 * @param memberId - The member identifier
 * @returns The target string
 */
export function buildAgentTarget(projectId: string, memberId: string): string {
	return `${projectId}/${memberId}`;
}

/**
 * Parse an agent target string into its components.
 *
 * @param target - The target string to parse
 * @returns Object with projectId and memberId, or null if invalid
 */
export function parseAgentTarget(target: string): { projectId: string; memberId: string } | null {
	const slashIndex = target.indexOf('/');
	if (slashIndex === -1) {
		return null;
	}
	const projectId = target.substring(0, slashIndex);
	const memberId = target.substring(slashIndex + 1);
	if (!projectId || !memberId) {
		return null;
	}
	return { projectId, memberId };
}

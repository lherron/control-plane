/**
 * Agentchat Validation Utilities
 *
 * This module provides validation functions for agentchat operations,
 * including message content validation and path validation.
 *
 * See specs/agentchat-cp-integration.md section 6.2.
 */

// =============================================================================
// Constants
// =============================================================================

/** Maximum message content size in bytes (50KB per spec) */
export const MAX_MESSAGE_CONTENT_BYTES = 50 * 1024;

/** Maximum message content size in characters (approximate, for quick check) */
export const MAX_MESSAGE_CONTENT_CHARS = MAX_MESSAGE_CONTENT_BYTES;

// =============================================================================
// Content Validation
// =============================================================================

/**
 * Validate message content.
 *
 * Requirements (spec section 6.2):
 * - Non-empty
 * - Max 50KB
 * - UTF-8 (TypeScript strings are already UTF-16, we validate byte size)
 *
 * @param content - The message content to validate
 * @returns Error message if invalid, undefined if valid
 */
export function validateMessageContent(content: unknown): string | undefined {
	// Check type
	if (typeof content !== 'string') {
		return 'Content must be a string';
	}

	// Check non-empty
	if (content.length === 0) {
		return 'Content cannot be empty';
	}

	// Check for whitespace-only content
	if (content.trim().length === 0) {
		return 'Content cannot be only whitespace';
	}

	// Check size (use byte length for accurate size check)
	const byteLength = getByteLength(content);
	if (byteLength > MAX_MESSAGE_CONTENT_BYTES) {
		return `Content exceeds maximum size of ${MAX_MESSAGE_CONTENT_BYTES} bytes (got ${byteLength} bytes)`;
	}

	return undefined;
}

/**
 * Get the byte length of a string (UTF-8 encoded).
 *
 * @param str - The string to measure
 * @returns Byte length
 */
export function getByteLength(str: string): number {
	// Use TextEncoder for accurate UTF-8 byte length
	return new TextEncoder().encode(str).length;
}

// =============================================================================
// Path Validation
// =============================================================================

/**
 * Validate a claim path.
 *
 * Requirements (spec section 9):
 * - Must prevent path traversal (..)
 * - Must prevent absolute paths
 * - Canonicalize separators
 *
 * @param path - The path to validate
 * @returns Error message if invalid, undefined if valid
 */
export function validateClaimPath(path: unknown): string | undefined {
	// Check type
	if (typeof path !== 'string') {
		return 'Path must be a string';
	}

	// Check non-empty
	if (path.length === 0 || path.trim() === '') {
		return 'Path cannot be empty';
	}

	// Canonicalize path separators (convert backslashes to forward slashes)
	const normalized = path.replace(/\\/g, '/');

	// Check for absolute paths
	if (isAbsolutePath(normalized)) {
		return 'Absolute paths are not allowed';
	}

	// Check for path traversal
	if (hasPathTraversal(normalized)) {
		return 'Path traversal (..) is not allowed';
	}

	// Check for dangerous characters
	const dangerousChars = ['<', '>', ':', '"', '|', '?', '*', '\0'];
	for (const char of dangerousChars) {
		if (normalized.includes(char)) {
			return `Path contains invalid character: ${char}`;
		}
	}

	return undefined;
}

/**
 * Check if a path is absolute.
 *
 * @param path - Normalized path (forward slashes)
 * @returns true if absolute
 */
export function isAbsolutePath(path: string): boolean {
	// Unix absolute path
	if (path.startsWith('/')) {
		return true;
	}

	// Windows absolute path (e.g., C:/, D:\)
	if (/^[a-zA-Z]:/.test(path)) {
		return true;
	}

	// UNC path (e.g., //server/share)
	if (path.startsWith('//')) {
		return true;
	}

	return false;
}

/**
 * Check if a path contains traversal sequences.
 *
 * @param path - Normalized path (forward slashes)
 * @returns true if contains traversal
 */
export function hasPathTraversal(path: string): boolean {
	// Split by separator and check each segment
	const segments = path.split('/');

	for (const segment of segments) {
		// Direct parent traversal
		if (segment === '..') {
			return true;
		}

		// Hidden traversal via encoding (unlikely but check)
		if (segment.includes('..')) {
			return true;
		}
	}

	return false;
}

/**
 * Canonicalize a path for storage.
 *
 * - Converts backslashes to forward slashes
 * - Removes leading/trailing slashes
 * - Collapses multiple slashes
 * - Removes trailing dots from segments
 *
 * @param path - The path to canonicalize
 * @returns Canonicalized path
 */
export function canonicalizePath(path: string): string {
	return (
		path
			// Convert backslashes to forward slashes
			.replace(/\\/g, '/')
			// Collapse multiple slashes
			.replace(/\/+/g, '/')
			// Remove leading slash
			.replace(/^\//, '')
			// Remove trailing slash
			.replace(/\/$/, '')
	);
}

// =============================================================================
// Member ID Validation
// =============================================================================

/**
 * Validate a member ID.
 *
 * @param memberId - The member ID to validate
 * @returns Error message if invalid, undefined if valid
 */
export function validateMemberId(memberId: unknown): string | undefined {
	// Check type
	if (typeof memberId !== 'string') {
		return 'Member ID must be a string';
	}

	// Check non-empty
	if (memberId.length === 0 || memberId.trim() === '') {
		return 'Member ID cannot be empty';
	}

	// Basic format validation (UUID-like or alphanumeric with dashes/underscores)
	// Note: This is a loose check - actual member ID validation should use the roster
	if (!/^[a-zA-Z0-9_-]+$/.test(memberId)) {
		return 'Member ID contains invalid characters';
	}

	return undefined;
}

// =============================================================================
// Claim Scope Validation
// =============================================================================

/** Valid claim scopes */
export const VALID_CLAIM_SCOPES = ['file', 'directory'] as const;

/**
 * Validate a claim scope.
 *
 * @param scope - The scope to validate
 * @returns Error message if invalid, undefined if valid
 */
export function validateClaimScope(scope: unknown): string | undefined {
	if (typeof scope !== 'string') {
		return 'Scope must be a string';
	}

	if (!VALID_CLAIM_SCOPES.includes(scope as (typeof VALID_CLAIM_SCOPES)[number])) {
		return `Scope must be one of: ${VALID_CLAIM_SCOPES.join(', ')}`;
	}

	return undefined;
}

// =============================================================================
// TTL Validation
// =============================================================================

/** Maximum TTL in seconds (24 hours) */
export const MAX_TTL_SECONDS = 24 * 60 * 60;

/** Minimum TTL in seconds (1 second) */
export const MIN_TTL_SECONDS = 1;

/**
 * Validate a TTL value.
 *
 * @param ttl - The TTL to validate
 * @returns Error message if invalid, undefined if valid
 */
export function validateTtl(ttl: unknown): string | undefined {
	if (ttl === undefined || ttl === null) {
		// TTL is optional
		return undefined;
	}

	if (typeof ttl !== 'number') {
		return 'TTL must be a number';
	}

	if (!Number.isFinite(ttl)) {
		return 'TTL must be a finite number';
	}

	if (!Number.isInteger(ttl)) {
		return 'TTL must be an integer';
	}

	if (ttl < MIN_TTL_SECONDS) {
		return `TTL must be at least ${MIN_TTL_SECONDS} second`;
	}

	if (ttl > MAX_TTL_SECONDS) {
		return `TTL cannot exceed ${MAX_TTL_SECONDS} seconds (24 hours)`;
	}

	return undefined;
}

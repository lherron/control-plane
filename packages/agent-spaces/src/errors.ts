/**
 * Custom error types for agent-spaces
 */

export class AgentSpacesError extends Error {
	constructor(
		message: string,
		public readonly code: string,
	) {
		super(message);
		this.name = 'AgentSpacesError';
	}
}

export class CatalogNotFoundError extends AgentSpacesError {
	constructor(
		public readonly itemType: string,
		public readonly itemId: string,
	) {
		super(`${itemType} not found: ${itemId}`, 'CATALOG_NOT_FOUND');
		this.name = 'CatalogNotFoundError';
	}
}

export class SpaceNotFoundError extends AgentSpacesError {
	constructor(public readonly spaceName: string) {
		super(`Space not found: ${spaceName}`, 'SPACE_NOT_FOUND');
		this.name = 'SpaceNotFoundError';
	}
}

export class InvalidCatalogRefError extends AgentSpacesError {
	constructor(public readonly ref: string) {
		super(`Invalid catalog reference: ${ref}`, 'INVALID_CATALOG_REF');
		this.name = 'InvalidCatalogRefError';
	}
}

export class DuplicateItemError extends AgentSpacesError {
	constructor(
		public readonly itemType: string,
		public readonly itemName: string,
	) {
		super(`Duplicate ${itemType}: ${itemName}`, 'DUPLICATE_ITEM');
		this.name = 'DuplicateItemError';
	}
}

export class BuildError extends AgentSpacesError {
	constructor(
		message: string,
		public readonly details?: string,
	) {
		super(message, 'BUILD_ERROR');
		this.name = 'BuildError';
	}
}

export class ArchiveError extends AgentSpacesError {
	constructor(
		message: string,
		public readonly details?: string,
	) {
		super(message, 'ARCHIVE_ERROR');
		this.name = 'ArchiveError';
	}
}

export class ValidationError extends AgentSpacesError {
	constructor(
		message: string,
		public readonly field?: string,
	) {
		super(message, 'VALIDATION_ERROR');
		this.name = 'ValidationError';
	}
}

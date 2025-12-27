/**
 * Tool types for authoring tools
 * Import from '@lherron/agent-spaces/tools'
 */

export interface JSONSchema {
	type?: string;
	properties?: Record<string, JSONSchema>;
	required?: string[];
	items?: JSONSchema;
	enum?: unknown[];
	description?: string;
	default?: unknown;
	[key: string]: unknown;
}

export interface ToolDefinition {
	name: string;
	description: string;
	inputSchema: JSONSchema;
}

export interface ToolContext {
	spaceRoot: string;
	workingDir: string;
	sessionId: string;
}

export interface TextContent {
	type: 'text';
	text: string;
}

export interface ImageSource {
	type: 'base64' | 'url';
	media_type?: string;
	data?: string;
	url?: string;
}

export interface ImageContent {
	type: 'image';
	source: ImageSource;
}

export interface FileContent {
	type: 'file';
	path: string;
	mimeType?: string;
}

export type ToolContent = TextContent | ImageContent | FileContent;

export interface ToolResult {
	success: boolean;
	content?: ToolContent[];
	error?: string;
}

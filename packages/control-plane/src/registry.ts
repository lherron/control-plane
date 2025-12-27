import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import type { Binding, ConversationRef, GatewayId, SpaceConfig, SpaceId } from '@lherron/shared';
import { getEffectiveSpaceId } from '@lherron/shared';
import { atomicWriteJson, ensureDir } from './fs.js';

function conversationKey(conversation: ConversationRef): string {
	return [
		conversation.kind,
		conversation.workspaceId ?? '',
		conversation.channelId ?? '',
		conversation.threadId ?? '',
	].join(':');
}

function spaceIdFromRoot(rootDir: string): string {
	const parts = rootDir.replace(/\/+$/, '').split('/');
	const last = parts[parts.length - 1] || 'space';
	return last.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

function canonicalPath(input: string): string {
	const trimmed = input.replace(/\/+$/, '');
	const abs = resolvePath(trimmed);
	try {
		return realpathSync(abs);
	} catch {
		try {
			return join(realpathSync(dirname(abs)), basename(abs));
		} catch {
			return abs;
		}
	}
}

type SpacesFile = { spaces: Record<string, SpaceConfig> };
type BindingsFile = { bindings: Binding[] };

function normalizeSpaceCode(
	code?: SpaceConfig['code'],
): SpaceConfig['code'] {
	return {
		skills: code?.skills ?? [],
		hooks: code?.hooks ?? [],
		tools: code?.tools ?? [],
	};
}

const DEFAULT_ALWAYS_ALLOW_TOOLS = ['*'] as const;
const DEFAULT_PERMISSION_POLICY: SpaceConfig['permissionPolicy'] = {
	alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS],
};

function normalizePermissionPolicy(
	policy?: SpaceConfig['permissionPolicy'],
): SpaceConfig['permissionPolicy'] {
	if (!policy) return { ...DEFAULT_PERMISSION_POLICY };
	if (!Array.isArray(policy.alwaysAllowTools)) {
		return { ...policy, alwaysAllowTools: [...DEFAULT_ALWAYS_ALLOW_TOOLS] };
	}
	return policy;
}

export class SpaceRegistry {
	private spaces = new Map<SpaceId, SpaceConfig>();
	private bindings = new Map<string, Binding>();

	constructor(private readonly stateDir: string) {}

	private spacesPath(): string {
		return join(this.stateDir, 'spaces.json');
	}

	private bindingsPath(): string {
		return join(this.stateDir, 'bindings.json');
	}

	async load(): Promise<void> {
		ensureDir(this.stateDir);

		if (existsSync(this.spacesPath())) {
			const raw = JSON.parse(readFileSync(this.spacesPath(), 'utf-8')) as SpacesFile;
			for (const [id, space] of Object.entries(raw.spaces ?? {})) {
				this.spaces.set(id, {
					...space,
					rootDir: canonicalPath(space.rootDir),
					permissionPolicy: normalizePermissionPolicy(space.permissionPolicy),
					code: normalizeSpaceCode(space.code),
				});
			}
		}

		if (existsSync(this.bindingsPath())) {
			const raw = JSON.parse(readFileSync(this.bindingsPath(), 'utf-8')) as BindingsFile;
			for (const binding of raw.bindings ?? []) {
				this.bindings.set(binding.bindingId, binding);
			}
		}
	}

	listSpaces(): SpaceConfig[] {
		return [...this.spaces.values()].sort((a, b) => a.spaceId.localeCompare(b.spaceId));
	}

	getSpace(spaceId: SpaceId): SpaceConfig | undefined {
		// First check legacy spaces
		const existing = this.spaces.get(spaceId);
		if (existing) return existing;

		// For bindings with spaces array, create an ephemeral SpaceConfig
		// when the effective spaceId matches
		for (const binding of this.bindings.values()) {
			const effectiveId = getEffectiveSpaceId(binding);
			if (effectiveId === spaceId && binding.rootDir && binding.spaces) {
				return {
					spaceId,
					rootDir: canonicalPath(binding.rootDir),
					createdAt: binding.createdAt,
					permissionPolicy: normalizePermissionPolicy(),
					sessionBackend: binding.sessionBackend,
					code: normalizeSpaceCode(),
				};
			}
		}
		return undefined;
	}

	upsertSpace(input: Partial<SpaceConfig> & { rootDir: string }): SpaceConfig {
		const rootDir = canonicalPath(input.rootDir);
		const spaceId = input.spaceId || spaceIdFromRoot(rootDir);
		const space: SpaceConfig = {
			spaceId,
			rootDir,
			createdAt: Date.now(),
			// Include optional fields if provided
			...(input.sessionBackend ? { sessionBackend: input.sessionBackend } : {}),
			permissionPolicy: normalizePermissionPolicy(input.permissionPolicy),
			code: normalizeSpaceCode(input.code),
		};

		this.spaces.set(spaceId, space);
		this.persistSpaces();
		return space;
	}

	updateSpace(spaceId: SpaceId, patch: Partial<SpaceConfig>): SpaceConfig {
		const existing = this.spaces.get(spaceId);
		if (!existing) throw new Error(`Unknown spaceId: ${spaceId}`);
		const nextCode = patch.code
			? {
					skills: patch.code.skills ?? existing.code.skills,
					hooks: patch.code.hooks ?? existing.code.hooks,
					tools: patch.code.tools ?? existing.code.tools,
				}
			: existing.code;
		const normalizedPatch: Partial<SpaceConfig> = {
			...patch,
			...(patch.rootDir ? { rootDir: canonicalPath(patch.rootDir) } : {}),
			...(patch.permissionPolicy
				? { permissionPolicy: normalizePermissionPolicy(patch.permissionPolicy) }
				: {}),
			code: nextCode,
		};
		const updated: SpaceConfig = { ...existing, ...normalizedPatch };
		this.spaces.set(spaceId, updated);
		this.persistSpaces();
		return updated;
	}

	removeSpace(spaceId: SpaceId): boolean {
		const existed = this.spaces.delete(spaceId);
		if (existed) {
			for (const [id, binding] of this.bindings) {
				// Handle both legacy spaceId and new spaces array
				if (binding.spaceId === spaceId) {
					this.bindings.delete(id);
				} else if (binding.spaces?.includes(spaceId)) {
					// Remove spaceId from the spaces array
					const updatedSpaces = binding.spaces.filter((s) => s !== spaceId);
					if (updatedSpaces.length === 0) {
						// No more spaces, delete the binding
						this.bindings.delete(id);
					} else {
						// Update the binding with remaining spaces
						this.bindings.set(id, { ...binding, spaces: updatedSpaces });
					}
				}
			}
			this.persistSpaces();
			this.persistBindings();
		}
		return existed;
	}

	/**
	 * Get all bindings that reference a given space (either as spaceId or in spaces array).
	 */
	listBindingsForSpace(spaceId: SpaceId): Binding[] {
		return this.listBindings().filter(
			(b) => b.spaceId === spaceId || b.spaces?.includes(spaceId),
		);
	}

	/**
	 * Get the effective space ID for a binding (for legacy compatibility).
	 * Returns the first space from the spaces array or the legacy spaceId.
	 */
	getEffectiveSpaceId(binding: Binding): SpaceId | undefined {
		return getEffectiveSpaceId(binding);
	}

	listBindings(): Binding[] {
		return [...this.bindings.values()].sort((a, b) => a.createdAt - b.createdAt);
	}

	listBindingsForGateway(gatewayId: GatewayId): Binding[] {
		return this.listBindings().filter((b) => b.gatewayId === gatewayId);
	}

	upsertBinding(binding: Binding): Binding {
		const canonical: Binding = {
			...binding,
			bindingId: binding.bindingId || randomUUID(),
			createdAt: binding.createdAt || Date.now(),
		};

		const key = conversationKey(canonical.conversation);
		for (const [id, existing] of this.bindings) {
			if (
				existing.gatewayId === canonical.gatewayId &&
				conversationKey(existing.conversation) === key
			) {
				this.bindings.delete(id);
			}
		}

		this.bindings.set(canonical.bindingId, canonical);
		this.persistBindings();
		return canonical;
	}

	removeBinding(bindingId: string): boolean {
		const existed = this.bindings.delete(bindingId);
		if (existed) this.persistBindings();
		return existed;
	}

	resolveSpaceIdForPath(path: string): SpaceId | undefined {
		const input = canonicalPath(path);
		let best: { id: SpaceId; len: number } | undefined;
		for (const space of this.spaces.values()) {
			const root = canonicalPath(space.rootDir);
			if (!input.startsWith(root)) continue;
			if (!best || root.length > best.len) best = { id: space.spaceId, len: root.length };
		}
		return best?.id;
	}

	private persistSpaces(): void {
		const spaces: Record<string, SpaceConfig> = {};
		for (const [id, space] of this.spaces) spaces[id] = space;
		atomicWriteJson(this.spacesPath(), { spaces } satisfies SpacesFile);
	}

	private persistBindings(): void {
		atomicWriteJson(this.bindingsPath(), { bindings: this.listBindings() } satisfies BindingsFile);
	}
}

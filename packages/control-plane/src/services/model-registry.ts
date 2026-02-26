import { harnessRegistry } from '@lherron/agent-spaces/engine';

export interface ModelInfo {
	id: string;
	name: string;
	harnessId: string;
	default?: boolean;
}

export interface IModelRegistry {
	getAvailableModels(): ModelInfo[];
	getModelIds(): string[];
	isModelValid(modelId: string): boolean;
}

export function loadModelRegistry(): IModelRegistry {
	const adapters = harnessRegistry.getAll();
	const models: ModelInfo[] = [];

	for (const adapter of adapters) {
		for (const model of adapter.models) {
			models.push({
				id: model.id,
				name: model.name,
				harnessId: adapter.id,
				default: model.default,
			});
		}
	}

	const modelIds = new Set(models.map((m) => m.id));

	return {
		getAvailableModels: () => models,
		getModelIds: () => Array.from(modelIds).sort(),
		isModelValid: (id) => modelIds.has(id),
	};
}

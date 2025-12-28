export function skillTemplate(name: string, description = ''): string {
	return `---\nname: ${name}\ndescription: ${description || `Describe ${name}`}\n---\n\n# ${name}\n\n${description || 'Add instructions, constraints, and examples here.'}\n`;
}

export function commandTemplate(name: string, description = ''): string {
	return `---\nname: ${name}\ndescription: ${description || `Describe ${name}`}\nallowedTools: []\n---\n\n# ${name}\n\n${description || 'Explain what this command does and how to use it.'}\n`;
}

export function hookTemplate(name: string, events: string[] = ['PreToolUse']): string {
	return `import type { HookInput, HookOutput } from '@lherron/agent-spaces/hooks';\n\n/**\n * @hook\n * @name ${name}\n * @description Describe what this hook does\n * @events ${events.join(', ')}\n */\nexport default async function hook(input: HookInput): Promise<HookOutput> {\n\tif (input.event === '${events[0]}') {\n\t\t// TODO: implement\n\t}\n\n\treturn { continue: true };\n}\n`;
}

export function toolTemplate(name: string, description = ''): string {
	return `import type { ToolDefinition, ToolContext } from '@lherron/agent-spaces/tools';\n\n/**\n * @tool\n * @name ${name}\n * @description ${description || `Describe ${name}`}\n */\nexport const definition: ToolDefinition = {\n\tname: '${name}',\n\tdescription: '${description || `Describe ${name}`}',\n\tinputSchema: {\n\t\ttype: 'object',\n\t\tproperties: {},\n\t\trequired: [],\n\t},\n};\n\nexport async function run(_ctx: ToolContext, _input: Record<string, unknown>) {\n\treturn { ok: true };\n}\n`;
}

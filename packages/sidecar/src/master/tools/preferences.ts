import { Type } from '@sinclair/typebox';

/**
 * User preference value (stored as JSON-serializable data).
 */
export type PreferenceValue = string | number | boolean | null;

/**
 * Stored preference with metadata.
 */
export interface StoredPreference {
	key: string;
	value: PreferenceValue;
	updatedAt: number;
}

/**
 * Parameters for get_user_preference tool.
 */
export interface GetPreferenceParams {
	key: string;
}

/**
 * Parameters for set_user_preference tool.
 */
export interface SetPreferenceParams {
	key: string;
	value: PreferenceValue;
}

/**
 * Callback to get a user preference.
 */
export type GetPreferenceCallback = (key: string) => Promise<StoredPreference | null>;

/**
 * Callback to set a user preference.
 */
export type SetPreferenceCallback = (key: string, value: PreferenceValue) => Promise<void>;

/**
 * Callback to list all user preferences.
 */
export type ListPreferencesCallback = () => Promise<StoredPreference[]>;

/**
 * Creates the get_user_preference tool for Master.
 */
export function createGetPreferenceTool(getPreference: GetPreferenceCallback) {
	const schema = Type.Object({
		key: Type.String({
			description:
				'The preference key to look up (e.g., "code_style", "preferred_language", "verbosity").',
		}),
	});

	return {
		name: 'get_user_preference',
		label: 'Get User Preference',
		description: `Look up a stored user preference.

Use this tool when:
- User asks "what's my preferred X?"
- User asks "do you remember my X?"
- You need to check a user preference before taking action

Common preference keys:
- code_style: tabs vs spaces, formatting preferences
- verbosity: brief vs detailed responses
- language: preferred programming language
- testing: testing preferences`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: GetPreferenceParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const pref = await getPreference(params.key);

			if (pref) {
				const age = Date.now() - pref.updatedAt;
				const ageStr = age < 86400000 ? 'today' : age < 604800000 ? 'this week' : 'a while ago';
				return {
					content: [
						{
							type: 'text' as const,
							text: `Preference "${params.key}": ${JSON.stringify(pref.value)} (set ${ageStr})`,
						},
					],
					details: {
						found: true,
						key: pref.key,
						value: pref.value,
						updatedAt: pref.updatedAt,
					},
				};
			}
			return {
				content: [
					{
						type: 'text' as const,
						text: `No preference found for "${params.key}".`,
					},
				],
				details: {
					found: false,
					key: params.key,
				},
			};
		},
	};
}

/**
 * Creates the set_user_preference tool for Master.
 */
export function createSetPreferenceTool(setPreference: SetPreferenceCallback) {
	const schema = Type.Object({
		key: Type.String({
			description:
				'The preference key to set (e.g., "code_style", "preferred_language", "verbosity").',
		}),
		value: Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()], {
			description: 'The value to store. Can be a string, number, boolean, or null to clear.',
		}),
	});

	return {
		name: 'set_user_preference',
		label: 'Set User Preference',
		description: `Store a user preference for future reference.

Use this tool when:
- User says "remember that I prefer X"
- User says "always use X" or "never do Y"
- User sets a preference explicitly
- User wants to save a configuration choice

Set value to null to clear/remove a preference.`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: SetPreferenceParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			await setPreference(params.key, params.value);

			const action = params.value === null ? 'cleared' : 'set';
			return {
				content: [
					{
						type: 'text' as const,
						text:
							params.value === null
								? `Preference "${params.key}" has been cleared.`
								: `Preference "${params.key}" set to ${JSON.stringify(params.value)}.`,
					},
				],
				details: {
					action,
					key: params.key,
					value: params.value,
				},
			};
		},
	};
}

/**
 * Creates the list_user_preferences tool for Master.
 */
export function createListPreferencesTool(listPreferences: ListPreferencesCallback) {
	const schema = Type.Object({});

	return {
		name: 'list_user_preferences',
		label: 'List User Preferences',
		description: `List all stored user preferences.

Use this tool when:
- User asks "what preferences do you have for me?"
- User asks "what do you remember about me?"
- User wants to see all stored settings`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			_params: Record<string, never>,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const prefs = await listPreferences();

			if (prefs.length === 0) {
				return {
					content: [
						{
							type: 'text' as const,
							text: 'No preferences stored yet.',
						},
					],
					details: {
						count: 0,
					},
				};
			}

			const lines = prefs.map((p) => `- ${p.key}: ${JSON.stringify(p.value)}`);
			return {
				content: [
					{
						type: 'text' as const,
						text: `Stored preferences:\n${lines.join('\n')}`,
					},
				],
				details: {
					count: prefs.length,
					keys: prefs.map((p) => p.key),
				},
			};
		},
	};
}

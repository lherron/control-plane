import { Type } from '@sinclair/typebox';

/**
 * Parameters for get_current_time tool.
 */
export interface TimeParams {
	format?: 'full' | 'time' | 'date';
	timezone?: string;
}

/**
 * Creates the get_current_time tool for Master.
 *
 * This tool allows Master to answer time/date questions accurately.
 * No external dependencies - uses system time.
 */
export function createTimeTool() {
	const schema = Type.Object({
		format: Type.Optional(
			Type.Union([Type.Literal('full'), Type.Literal('time'), Type.Literal('date')], {
				description:
					'What to return: "full" for date and time, "time" for time only, "date" for date only. Defaults to "full".',
			}),
		),
		timezone: Type.Optional(
			Type.String({
				description:
					'Timezone to use (e.g., "America/New_York", "UTC"). Defaults to system timezone.',
			}),
		),
	});

	return {
		name: 'get_current_time',
		label: 'Get Current Time',
		description: `Get the current time and/or date.

Use this tool when:
- User asks "what time is it?"
- User asks "what's the date?"
- User asks about today's day of the week`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: TimeParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const now = new Date();
			const format = params.format ?? 'full';
			const timezone = params.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

			let text: string;
			try {
				const options: Intl.DateTimeFormatOptions = { timeZone: timezone };

				if (format === 'time') {
					options.hour = '2-digit';
					options.minute = '2-digit';
					options.second = '2-digit';
					options.hour12 = true;
					text = now.toLocaleTimeString('en-US', options);
				} else if (format === 'date') {
					options.weekday = 'long';
					options.year = 'numeric';
					options.month = 'long';
					options.day = 'numeric';
					text = now.toLocaleDateString('en-US', options);
				} else {
					options.weekday = 'long';
					options.year = 'numeric';
					options.month = 'long';
					options.day = 'numeric';
					options.hour = '2-digit';
					options.minute = '2-digit';
					options.hour12 = true;
					text = now.toLocaleString('en-US', options);
				}
			} catch {
				// Fallback if timezone is invalid
				text = now.toLocaleString();
			}

			return {
				content: [
					{
						type: 'text' as const,
						text: `Current ${format === 'time' ? 'time' : format === 'date' ? 'date' : 'date and time'}: ${text} (${timezone})`,
					},
				],
				details: {
					timestamp: now.toISOString(),
					timezone,
					format,
				},
			};
		},
	};
}

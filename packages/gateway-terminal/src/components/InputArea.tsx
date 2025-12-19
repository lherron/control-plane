import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import React, { useState, useCallback } from 'react';

export interface InputAreaProps {
	onSubmit: (content: string, isCommand: boolean, command?: { name: string; args?: string }) => void;
	disabled?: boolean;
	disabledReason?: string;
	placeholder?: string;
	focused?: boolean;
}

function parseCommand(input: string): { isCommand: boolean; command?: { name: string; args?: string } } {
	const trimmed = input.trim();
	if (trimmed.startsWith('/rex ') || trimmed === '/rex') {
		const rest = trimmed.slice(5).trim();
		const parts = rest.split(/\s+/);
		const name = parts[0] ?? '';
		const args = parts.slice(1).join(' ') || undefined;
		return { isCommand: true, command: { name, args } };
	}
	return { isCommand: false };
}

export function InputArea({
	onSubmit,
	disabled,
	disabledReason,
	placeholder,
	focused = true,
}: InputAreaProps): React.ReactElement {
	const [value, setValue] = useState('');

	const handleSubmit = useCallback(
		(input: string) => {
			if (!input.trim()) return;

			const { isCommand, command } = parseCommand(input);
			onSubmit(input, isCommand, command);
			setValue('');
		},
		[onSubmit],
	);

	// Disabled state - minimal
	if (disabled) {
		return (
			<Box paddingX={1} paddingY={0}>
				<Text dimColor>  {disabledReason ?? 'Waiting...'}</Text>
			</Box>
		);
	}

	// Active input - Claude Code style
	return (
		<Box paddingX={1} paddingY={0}>
			{/* Simple prompt */}
			<Text color="cyan" bold>{'>'} </Text>

			{/* Input field */}
			<Box flexGrow={1}>
				<TextInput
					value={value}
					onChange={setValue}
					onSubmit={handleSubmit}
					placeholder={placeholder ?? ''}
					focus={focused}
				/>
			</Box>

			{/* Send hint on right */}
			<Text dimColor>↵ send</Text>
		</Box>
	);
}

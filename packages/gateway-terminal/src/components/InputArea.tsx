import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import type React from 'react';
import { useCallback, useRef, useState } from 'react';

export interface InputAreaProps {
	onSubmit: (
		content: string,
		isCommand: boolean,
		command?: { name: string; args?: string },
	) => void;
	onQuit?: () => void;
	disabled?: boolean;
	disabledReason?: string;
	placeholder?: string;
	focused?: boolean;
}

function parseCommand(input: string): {
	isCommand: boolean;
	command?: { name: string; args?: string };
} {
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
	onQuit,
	disabled,
	disabledReason,
	placeholder,
	focused = true,
}: InputAreaProps): React.ReactElement {
	const [value, setValue] = useState('');
	const historyRef = useRef<string[]>([]);
	const [historyIndex, setHistoryIndex] = useState(-1);
	const [savedInput, setSavedInput] = useState('');

	const handleSubmit = useCallback(
		(input: string) => {
			if (!input.trim()) return;

			// Handle /quit command locally
			if (input.trim() === '/quit') {
				onQuit?.();
				return;
			}

			// Add to history (avoid duplicates of the last entry)
			const history = historyRef.current;
			if (history.length === 0 || history[history.length - 1] !== input) {
				history.push(input);
			}

			// Reset history navigation
			setHistoryIndex(-1);
			setSavedInput('');

			const { isCommand, command } = parseCommand(input);
			onSubmit(input, isCommand, command);
			setValue('');
		},
		[onSubmit, onQuit],
	);

	// Handle up/down arrow for history navigation
	useInput(
		(input, key) => {
			const history = historyRef.current;
			if (history.length === 0) return;

			if (key.upArrow) {
				if (historyIndex === -1) {
					// Save current input before navigating history
					setSavedInput(value);
					setHistoryIndex(history.length - 1);
					setValue(history[history.length - 1]);
				} else if (historyIndex > 0) {
					setHistoryIndex(historyIndex - 1);
					setValue(history[historyIndex - 1]);
				}
			} else if (key.downArrow) {
				if (historyIndex === -1) return;

				if (historyIndex < history.length - 1) {
					setHistoryIndex(historyIndex + 1);
					setValue(history[historyIndex + 1]);
				} else {
					// Return to saved input
					setHistoryIndex(-1);
					setValue(savedInput);
				}
			}
		},
		{ isActive: focused && !disabled },
	);

	// Disabled state - minimal
	if (disabled) {
		return (
			<Box paddingX={1} paddingY={0}>
				<Text dimColor> {disabledReason ?? 'Waiting...'}</Text>
			</Box>
		);
	}

	// Active input - Claude Code style
	return (
		<Box paddingX={1} paddingY={0}>
			{/* Simple prompt */}
			<Text color="cyan" bold>
				{'>'}{' '}
			</Text>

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

import type { RenderAction } from '@lherron/shared';
import { Box, Text, useInput } from 'ink';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';

export interface ActionBarProps {
	actions: RenderAction[];
	onActionSelect: (actionId: string) => void;
	disabled?: boolean;
	focused?: boolean;
}

// Action button - simple text with color
function ActionButton({
	action,
	isSelected,
	index,
	disabled,
}: {
	action: RenderAction;
	isSelected: boolean;
	index: number;
	disabled?: boolean;
}): React.ReactElement {
	const getColor = () => {
		if (disabled) return 'gray';
		switch (action.kind) {
			case 'approve':
				return 'green';
			case 'deny':
				return 'red';
			case 'always_allow':
				return 'blue';
			default:
				return 'white';
		}
	};

	const color = getColor();

	return (
		<Box>
			<Text dimColor>{index + 1}:</Text>
			<Text color={color} bold={isSelected} inverse={isSelected}>
				{action.label}
			</Text>
		</Box>
	);
}

export function ActionBar({
	actions,
	onActionSelect,
	disabled,
	focused = true,
}: ActionBarProps): React.ReactElement {
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [confirming, setConfirming] = useState(false);

	const actionsKey = actions.map((action) => action.id).join('|');
	const prevActionsKeyRef = useRef<string>('');

	useEffect(() => {
		if (prevActionsKeyRef.current === actionsKey) return;
		prevActionsKeyRef.current = actionsKey;
		setSelectedIndex(0);
		setConfirming(false);
	}, [actionsKey]);

	useInput(
		(input, key) => {
			if (disabled) return;

			if (key.leftArrow || input === 'h') {
				setSelectedIndex((i) => Math.max(0, i - 1));
				setConfirming(false);
			} else if (key.rightArrow || input === 'l') {
				setSelectedIndex((i) => Math.min(actions.length - 1, i + 1));
				setConfirming(false);
			} else if (key.return) {
				const action = actions[selectedIndex];
				if (action) {
					if (action.kind === 'deny' && !confirming) {
						setConfirming(true);
						return;
					}
					onActionSelect(action.id);
				}
			} else if (key.escape) {
				setConfirming(false);
			}

			const num = Number.parseInt(input, 10);
			if (num >= 1 && num <= actions.length) {
				setSelectedIndex(num - 1);
			}
		},
		{ isActive: !disabled && actions.length > 0 && focused },
	);

	if (actions.length === 0) {
		return <Box />;
	}

	const selectedAction = actions[selectedIndex];

	return (
		<Box flexDirection="column" paddingX={1}>
			{/* Actions row */}
			<Box>
				<Text color="yellow">! </Text>
				{actions.map((action, i) => (
					<Box key={action.id} marginRight={2}>
						<ActionButton
							action={action}
							isSelected={i === selectedIndex && focused}
							index={i}
							disabled={disabled}
						/>
					</Box>
				))}
				<Box flexGrow={1} />
				<Text dimColor>←/→ ↵</Text>
			</Box>

			{/* Confirmation for deny */}
			{confirming && selectedAction?.kind === 'deny' && (
				<Box>
					<Text color="red"> Confirm deny? ↵ yes, Esc cancel</Text>
				</Box>
			)}
		</Box>
	);
}

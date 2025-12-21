import { Box, Text } from 'ink';
import type React from 'react';
import { useEffect, useState } from 'react';

interface ShimmerTextProps {
	text?: string;
	/** Speed of the shimmer sweep in ms (lower = faster) */
	speed?: number;
	/** Width of the shimmer glow (number of characters affected) */
	glowWidth?: number;
}

export function ShimmerText({
	text = 'Thinking',
	speed = 120,
	glowWidth = 3,
}: ShimmerTextProps): React.ReactElement {
	const [position, setPosition] = useState(0);
	const extendedLength = text.length + glowWidth * 2;

	useEffect(() => {
		const interval = setInterval(() => {
			setPosition((p) => (p + 1) % extendedLength);
		}, speed);
		return () => clearInterval(interval);
	}, [extendedLength, speed]);

	// Calculate styling for each character based on distance from light position
	const getCharStyle = (index: number): { bold: boolean; dim: boolean } => {
		const lightPos = position - glowWidth;
		const distance = Math.abs(index - lightPos);

		if (distance === 0) {
			// Peak brightness
			return { bold: true, dim: false };
		}
		if (distance <= glowWidth) {
			// Falloff zone
			const intensity = 1 - distance / (glowWidth + 1);
			if (intensity > 0.5) {
				return { bold: false, dim: false };
			}
			return { bold: false, dim: true };
		}
		// Base dim state
		return { bold: false, dim: true };
	};

	const charCounts = new Map<string, number>();

	return (
		<Box>
			{text.split('').map((char, i) => {
				const seen = charCounts.get(char) ?? 0;
				charCounts.set(char, seen + 1);
				const style = getCharStyle(i);
				return (
					<Text key={`c:${char}:${seen}`} bold={style.bold} dimColor={style.dim}>
						{char}
					</Text>
				);
			})}
		</Box>
	);
}

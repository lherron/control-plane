import { useMemo, type CSSProperties } from 'react';
import { useSpacesSettings } from '@/contexts/SpacesSettingsContext';

function hashString(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i += 1) {
		hash = (hash << 5) - hash + input.charCodeAt(i);
		hash |= 0;
	}
	return Math.abs(hash);
}

function buildColorFromHue(hue: number) {
	const bg = `hsl(${hue} 28% 22%)`;
	const fg = `hsl(${hue} 75% 88%)`;
	const border = `hsl(${hue} 35% 35% / 0.6)`;
	return { bg, fg, border };
}

export function useLayerColor(name: string) {
	const { settings } = useSpacesSettings();
	return useMemo(() => {
		const override = settings.layerOverrides[name];
		if (override) {
			return {
				bg: override,
				fg: '#0b0b0b',
				border: override,
			};
		}
		const hue = hashString(name) % 360;
		return buildColorFromHue(hue);
	}, [name, settings.layerOverrides]);
}

export function layerColorStyle(name: string, overrides?: Record<string, string>) {
	const override = overrides?.[name];
	if (override) {
		return {
			'--layer-bg': override,
			'--layer-fg': '#0b0b0b',
			'--layer-border': override,
		} as CSSProperties;
	}
	const hue = hashString(name) % 360;
	const { bg, fg, border } = buildColorFromHue(hue);
	return {
		'--layer-bg': bg,
		'--layer-fg': fg,
		'--layer-border': border,
	} as CSSProperties;
}

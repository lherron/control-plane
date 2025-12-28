import type { ReactNode } from 'react';
import { layerColorStyle } from '@/lib/layer-colors';
import { useSpacesSettings } from '@/contexts/SpacesSettingsContext';
import { cn } from '@/lib/utils';

export function LayerBadge({ name, children, className }: { name: string; children?: ReactNode; className?: string }) {
	const { settings } = useSpacesSettings();
	const style = layerColorStyle(name, settings.layerOverrides);
	return (
		<span className={cn('layer-chip', className)} style={style}>
			{children ?? name}
		</span>
	);
}

export function LayerPill({ name, children, className }: { name: string; children?: ReactNode; className?: string }) {
	const { settings } = useSpacesSettings();
	const style = layerColorStyle(name, settings.layerOverrides);
	return (
		<span className={cn('layer-pill', className)} style={style}>
			{children ?? name}
		</span>
	);
}

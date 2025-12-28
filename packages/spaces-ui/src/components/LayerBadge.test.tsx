import { render, screen } from '@testing-library/react';
import { it, expect } from 'vitest';
import { LayerBadge } from './LayerBadge';
import { SpacesSettingsProvider } from '../contexts';

it('renders the layer name', () => {
	render(
		<SpacesSettingsProvider>
			<LayerBadge name="alpha" />
		</SpacesSettingsProvider>
	);

	expect(screen.getByText('alpha')).toBeInTheDocument();
});

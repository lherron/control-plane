import { Outlet, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { useMemo } from 'react';
import { CommandPalette } from '@/components/CommandPalette';
import { DiagnosticsDrawer } from '@/components/DiagnosticsDrawer';

export function AppShell() {
	const navigate = useNavigate();
	const commands = useMemo(
		() => [
			{
				id: 'nav-spaces',
				label: 'Go to Spaces',
				keywords: ['spaces', 'library'],
				action: () => navigate('/spaces'),
			},
			{
				id: 'nav-catalog',
				label: 'Go to Catalog',
				keywords: ['catalog', 'skills', 'hooks', 'tools'],
				action: () => navigate('/catalog'),
			},
			{
				id: 'nav-compose',
				label: 'Go to Compose',
				keywords: ['compose', 'merge'],
				action: () => navigate('/compose'),
			},
			{
				id: 'nav-archives',
				label: 'Go to Archives',
				keywords: ['archives', 'pack', 'unpack'],
				action: () => navigate('/archives'),
			},
			{
				id: 'nav-settings',
				label: 'Go to Settings',
				keywords: ['settings', 'config'],
				action: () => navigate('/settings'),
			},
			{
				id: 'create-space',
				label: 'Create new space',
				keywords: ['new', 'space', 'init'],
				action: () => navigate('/spaces?create=1'),
			},
			{
				id: 'create-catalog-skill',
				label: 'Create catalog item',
				keywords: ['catalog', 'create'],
				action: () => navigate('/catalog?create=1'),
			},
		],
		[navigate]
	);

	return (
		<div className="min-h-screen bg-background noise">
			<Sidebar />
			<div className="pl-64 min-h-screen flex flex-col">
				<Header />
				<main className="flex-1 p-6">
					<Outlet />
				</main>
			</div>
			<CommandPalette commands={commands} />
			<DiagnosticsDrawer />
		</div>
	);
}

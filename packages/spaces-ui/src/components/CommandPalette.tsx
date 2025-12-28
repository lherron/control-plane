import { useEffect, useMemo, useState } from 'react';
import { Command as CommandIcon, CornerDownLeft, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export interface PaletteCommand {
	id: string;
	label: string;
	keywords?: string[];
	hint?: string;
	action: () => void;
}

export function CommandPalette({ commands }: { commands: PaletteCommand[] }) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return commands;
		return commands.filter((command) => {
			const haystack = [command.label, ...(command.keywords ?? [])].join(' ').toLowerCase();
			return haystack.includes(q);
		});
	}, [commands, query]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				setOpen((value) => !value);
			}
			if (event.key === 'Escape') {
				setOpen(false);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	useEffect(() => {
		const onOpen = () => setOpen(true);
		const onToggle = () => setOpen((value) => !value);
		window.addEventListener('command-palette:open', onOpen as EventListener);
		window.addEventListener('command-palette:toggle', onToggle as EventListener);
		return () => {
			window.removeEventListener('command-palette:open', onOpen as EventListener);
			window.removeEventListener('command-palette:toggle', onToggle as EventListener);
		};
	}, []);

	useEffect(() => {
		if (!open) {
			setQuery('');
		}
	}, [open]);

	if (!open) return null;

	return (
		<div className="fixed inset-0 z-50 flex items-start justify-center p-4" role="dialog" aria-modal="true">
			<div className="absolute inset-0 bg-background/70 backdrop-blur" onClick={() => setOpen(false)} />
			<div className="relative w-full max-w-2xl rounded-2xl border border-border bg-card shadow-2xl">
				<div className="flex items-center gap-3 border-b border-border px-5 py-4">
					<CommandIcon className="h-4 w-4 text-primary" />
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Jump to space, create, resolve, materialize..."
						aria-label="Search commands"
						className="flex-1 bg-transparent text-sm outline-none"
						autoFocus
					/>
					<Button variant="ghost" size="icon-sm" onClick={() => setOpen(false)} aria-label="Close command palette">
						<Search className="h-4 w-4 text-muted-foreground" />
					</Button>
				</div>
				<div className="max-h-[60vh] overflow-y-auto p-2">
					{filtered.length === 0 && (
						<div className="px-4 py-6 text-sm text-muted-foreground">No commands found.</div>
					)}
					{filtered.map((command) => (
						<button
							key={command.id}
							onClick={() => {
								command.action();
								setOpen(false);
							}}
							className={cn(
								'w-full rounded-lg px-4 py-3 text-left text-sm transition',
								'hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
							)}
						>
							<div className="flex items-center justify-between gap-4">
								<div>
									<div className="font-medium text-foreground">{command.label}</div>
									{command.hint && (
										<div className="text-xs text-muted-foreground">{command.hint}</div>
									)}
								</div>
								<div className="flex items-center gap-2 text-xs text-muted-foreground">
									<CornerDownLeft className="h-3 w-3" />
									Enter
								</div>
							</div>
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

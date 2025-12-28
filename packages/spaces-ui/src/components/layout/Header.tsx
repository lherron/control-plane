import { useLocation } from 'react-router-dom';
import { Command, Search, Clock, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';

const routeTitles: Record<string, { title: string; subtitle?: string }> = {
	'/': { title: 'Spaces', subtitle: 'Local space library' },
	'/spaces': { title: 'Spaces', subtitle: 'Local space library' },
	'/catalog': { title: 'Catalog', subtitle: 'Global skill library' },
	'/compose': { title: 'Compose', subtitle: 'Layered merge preview' },
	'/archives': { title: 'Archives', subtitle: 'Pack · Validate · Unpack' },
	'/settings': { title: 'Settings', subtitle: 'Paths & preferences' },
};

export function Header() {
	const location = useLocation();
	const [time, setTime] = useState(new Date());

	useEffect(() => {
		const timer = setInterval(() => setTime(new Date()), 1000);
		return () => clearInterval(timer);
	}, []);

	// Get route info, handling dynamic routes
	const getRouteInfo = () => {
		const basePath = '/' + location.pathname.split('/')[1];
		return routeTitles[basePath] || routeTitles[location.pathname] || { title: 'Spaces' };
	};

	const route = getRouteInfo();

	return (
		<header className="h-14 border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-40">
			<div className="h-full px-6 flex items-center justify-between">
				{/* Title section */}
				<div className="flex items-center gap-4">
					<div>
						<h1 className="font-display text-base font-medium tracking-tight">
							{route.title}
						</h1>
						{route.subtitle && (
							<p className="text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
								{route.subtitle}
							</p>
						)}
					</div>
				</div>

				{/* Right section */}
				<div className="flex items-center gap-3">
					{/* Status indicators */}
					<div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-muted/50 border border-border text-[10px] uppercase tracking-wider">
						<Layers className="w-3 h-3 text-status-healthy" />
						<span className="text-muted-foreground">Spaces Ready</span>
					</div>

					{/* Clock */}
					<div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-muted/50 border border-border text-xs font-mono">
						<Clock className="w-3 h-3 text-muted-foreground" />
						<span className="tabular-nums text-foreground">
							{time.toLocaleTimeString('en-US', { hour12: false })}
						</span>
						<span className="text-muted-foreground text-[10px]">
							UTC{time.getTimezoneOffset() <= 0 ? '+' : ''}
							{-time.getTimezoneOffset() / 60}
						</span>
					</div>

					{/* Divider */}
					<div className="h-6 w-px bg-border" />

					{/* Command palette hint */}
					<Button
						variant="ghost"
						size="icon-sm"
						className="text-muted-foreground hover:text-foreground"
						aria-label="Open command palette"
						onClick={() => {
							window.dispatchEvent(new Event('command-palette:open'));
						}}
					>
						<Search className="w-4 h-4" />
					</Button>
					<div className="hidden sm:flex items-center gap-1 px-2 py-1 rounded-md bg-muted/40 border border-border text-[10px] uppercase tracking-widest text-muted-foreground">
						<Command className="w-3 h-3" />
						Cmd/K
					</div>
				</div>
			</div>
		</header>
	);
}

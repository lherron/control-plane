import { useLocation } from 'react-router-dom';
import { Bell, Search, Clock, Signal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';

const routeTitles: Record<string, { title: string; subtitle?: string }> = {
	'/': { title: 'Dashboard', subtitle: 'System Overview' },
	'/projects': { title: 'Projects', subtitle: 'Project Management' },
	'/sessions': { title: 'Sessions', subtitle: 'Active Sessions' },
	'/runs': { title: 'Runs', subtitle: 'Execution Queue' },
	'/bindings': { title: 'Bindings', subtitle: 'Gateway Bindings' },
	'/gateways': { title: 'Gateways', subtitle: 'Connected Gateways' },
	'/catalog': { title: 'Catalog', subtitle: 'Shared Skills, Hooks & Tools' },
	'/audit': { title: 'Audit Log', subtitle: 'System Events' },
	'/guardrails': { title: 'Guardrails', subtitle: 'Runtime Limits' },
	'/system': { title: 'System', subtitle: 'Diagnostics & Health' },
	'/settings': { title: 'Settings', subtitle: 'Configuration' },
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
		return routeTitles[basePath] || routeTitles[location.pathname] || { title: 'Rex Control' };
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
						<Signal className="w-3 h-3 text-status-healthy" />
						<span className="text-muted-foreground">CP Online</span>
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

					{/* Search */}
					<Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-foreground">
						<Search className="w-4 h-4" />
					</Button>

					{/* Notifications */}
					<Button variant="ghost" size="icon-sm" className="relative text-muted-foreground hover:text-foreground">
						<Bell className="w-4 h-4" />
						<span className="absolute top-1 right-1 w-2 h-2 bg-primary rounded-full" />
					</Button>
				</div>
			</div>
		</header>
	);
}

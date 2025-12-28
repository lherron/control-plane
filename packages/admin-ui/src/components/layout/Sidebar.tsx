import { NavLink, useLocation } from 'react-router-dom';
import { cn } from '@/lib/utils';
import {
	LayoutDashboard,
	FolderKanban,
	Radio,
	Zap,
	Link2,
	Router,
	Activity,
	Settings,
	BookOpen,
	FileSearch,
	Shield,
	Hexagon,
	ChevronRight,
	CircleDot,
} from 'lucide-react';

const navigationGroups = [
	{
		label: 'Operations',
		items: [
			{ name: 'Dashboard', href: '/', icon: LayoutDashboard },
			{ name: 'Projects', href: '/projects', icon: FolderKanban },
			{ name: 'Sessions', href: '/sessions', icon: Radio },
			{ name: 'Runs', href: '/runs', icon: Zap },
			{ name: 'Catalog', href: '/catalog', icon: BookOpen },
		],
	},
	{
		label: 'Infrastructure',
		items: [
			{ name: 'Bindings', href: '/bindings', icon: Link2 },
			{ name: 'Gateways', href: '/gateways', icon: Router },
		],
	},
	{
		label: 'System',
		items: [
			{ name: 'Health', href: '/system', icon: Activity },
			{ name: 'Audit', href: '/audit', icon: FileSearch },
			{ name: 'Guardrails', href: '/guardrails', icon: Shield },
			{ name: 'Settings', href: '/settings', icon: Settings },
		],
	},
];

export function Sidebar() {
	const location = useLocation();

	return (
		<aside className="fixed inset-y-0 left-0 z-50 w-64 bg-sidebar border-r border-sidebar-border flex flex-col">
			{/* Logo / Header */}
			<div className="h-16 flex items-center px-5 border-b border-sidebar-border">
				<div className="flex items-center gap-3">
					<div className="relative">
						<div className="w-9 h-9 rounded-lg bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/30 flex items-center justify-center">
							<Hexagon className="w-5 h-5 text-primary" strokeWidth={1.5} />
						</div>
						<div className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-status-healthy border-2 border-sidebar" />
					</div>
					<div>
						<h1 className="font-display font-semibold text-sm tracking-tight text-sidebar-foreground">
							Rex Control
						</h1>
						<p className="text-[9px] uppercase tracking-[0.2em] text-primary font-medium">
							Mission Control
						</p>
					</div>
				</div>
			</div>

			{/* Navigation */}
			<nav className="flex-1 px-3 py-5 overflow-y-auto">
				{navigationGroups.map((group, groupIndex) => (
					<div key={group.label} className={cn(groupIndex > 0 && 'mt-6')}>
						{/* Section Header */}
						<div className="flex items-center gap-2 px-3 mb-3">
							<CircleDot className="w-2.5 h-2.5 text-primary" />
							<span className="section-header">{group.label}</span>
						</div>

						{/* Navigation Items */}
						<div className="space-y-0.5">
							{group.items.map((item) => {
								const isActive =
									location.pathname === item.href ||
									(item.href !== '/' && location.pathname.startsWith(item.href));

								return (
									<NavLink
										key={item.name}
										to={item.href}
										className={cn(
											'group flex items-center gap-3 px-3 py-2.5 rounded-md text-sm transition-all duration-150',
											isActive
												? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
												: 'text-sidebar-foreground/60 hover:bg-sidebar-accent/40 hover:text-sidebar-foreground'
										)}
									>
										<item.icon
											className={cn(
												'w-4 h-4 transition-colors',
												isActive
													? 'text-primary'
													: 'text-muted-foreground group-hover:text-sidebar-foreground'
											)}
											strokeWidth={isActive ? 2 : 1.5}
										/>
										<span className="flex-1">{item.name}</span>
										{isActive && (
											<ChevronRight className="w-3.5 h-3.5 text-primary" />
										)}
									</NavLink>
								);
							})}
						</div>
					</div>
				))}
			</nav>

			{/* Footer / Status */}
			<div className="p-4 border-t border-sidebar-border">
				<div className="rounded-md bg-sidebar-accent/50 px-3 py-2.5">
					<div className="flex items-center gap-2">
						<span className="relative flex h-2 w-2">
							<span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-healthy opacity-75" />
							<span className="relative inline-flex rounded-full h-2 w-2 bg-status-healthy" />
						</span>
						<span className="text-xs font-medium text-sidebar-foreground">
							Control Plane Online
						</span>
					</div>
					<p className="text-[10px] text-muted-foreground mt-1 ml-4">
						All systems operational
					</p>
				</div>
			</div>
		</aside>
	);
}

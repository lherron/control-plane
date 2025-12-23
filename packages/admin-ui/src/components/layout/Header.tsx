import { useLocation } from 'react-router-dom';
import { Bell, Search, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';

const routeTitles: Record<string, { title: string; subtitle?: string }> = {
  '/': { title: 'Dashboard', subtitle: 'System Overview' },
  '/projects': { title: 'Projects', subtitle: 'Project Management' },
  '/sessions': { title: 'Sessions', subtitle: 'Active Sessions' },
  '/bindings': { title: 'Bindings', subtitle: 'Gateway Bindings' },
  '/gateways': { title: 'Gateways', subtitle: 'Connected Gateways' },
  '/system': { title: 'System', subtitle: 'Diagnostics & Health' },
};

export function Header() {
  const location = useLocation();
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const route = routeTitles[location.pathname] || { title: 'Rex Control' };

  return (
    <header className="h-16 border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-40">
      <div className="h-full px-6 flex items-center justify-between">
        {/* Title section */}
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{route.title}</h1>
          {route.subtitle && (
            <p className="text-xs text-muted-foreground">{route.subtitle}</p>
          )}
        </div>

        {/* Right section */}
        <div className="flex items-center gap-4">
          {/* Clock */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded bg-secondary/50 border border-border text-xs font-mono">
            <Clock className="w-3 h-3 text-muted-foreground" />
            <span className="tabular-nums">
              {time.toLocaleTimeString('en-US', { hour12: false })}
            </span>
            <span className="text-muted-foreground">UTC{time.getTimezoneOffset() <= 0 ? '+' : ''}{-time.getTimezoneOffset() / 60}</span>
          </div>

          {/* Search */}
          <Button variant="ghost" size="icon" className="relative">
            <Search className="w-4 h-4" />
          </Button>

          {/* Notifications */}
          <Button variant="ghost" size="icon" className="relative">
            <Bell className="w-4 h-4" />
            <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-status-warning rounded-full" />
          </Button>
        </div>
      </div>
    </header>
  );
}

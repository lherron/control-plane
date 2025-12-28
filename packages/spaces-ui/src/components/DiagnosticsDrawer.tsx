import { useState } from 'react';
import { FileSearch, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDiagnostics } from '@/contexts/DiagnosticsContext';

export function DiagnosticsDrawer() {
	const { entry } = useDiagnostics();
	const [open, setOpen] = useState(false);

	if (!entry) return null;

	return (
		<div className="fixed bottom-6 right-6 z-40">
			<Button size="sm" className="shadow-lg" onClick={() => setOpen(true)}>
				<FileSearch className="w-4 h-4 mr-2" />
				Diagnostics
			</Button>
			{open && (
				<div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
					<div className="absolute inset-0 bg-background/40" onClick={() => setOpen(false)} />
					<div className="relative w-full max-w-lg h-full bg-card border-l border-border shadow-xl flex flex-col">
						<div className="flex items-center justify-between px-4 py-3 border-b border-border">
							<div>
								<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Last Operation</div>
								<div className="font-display text-lg font-medium">{entry.title}</div>
							</div>
							<Button variant="ghost" size="icon-sm" onClick={() => setOpen(false)} aria-label="Close diagnostics">
								<X className="w-4 h-4" />
							</Button>
						</div>
						<div className="px-4 py-3 border-b border-border text-xs text-muted-foreground">
							<div>Status: <span className="text-foreground">{entry.status}</span></div>
							<div>Started: {new Date(entry.startedAt).toLocaleTimeString()}</div>
							{entry.completedAt && <div>Completed: {new Date(entry.completedAt).toLocaleTimeString()}</div>}
							{entry.error && <div className="text-status-error">{entry.error}</div>}
						</div>
						<div className="flex-1 overflow-y-auto p-4 space-y-3">
							{entry.payload && (
								<pre className="text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">
									{JSON.stringify(entry.payload, null, 2)}
								</pre>
							)}
							{entry.logs.length === 0 ? (
								<div className="text-xs text-muted-foreground">No logs captured.</div>
							) : (
								<div className="space-y-2">
									{entry.logs.map((line, index) => (
										<div key={`${line}-${index}`} className="text-xs font-mono text-muted-foreground">
											{line}
										</div>
									))}
								</div>
							)}
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

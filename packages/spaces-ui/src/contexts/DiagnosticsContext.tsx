import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

export interface DiagnosticEntry {
	id: string;
	title: string;
	status: 'success' | 'error' | 'running';
	startedAt: number;
	completedAt?: number;
	payload?: Record<string, unknown>;
	logs: string[];
	error?: string;
}

interface DiagnosticsContextValue {
	entry: DiagnosticEntry | null;
	setEntry: (entry: DiagnosticEntry | null) => void;
	appendLog: (line: string) => void;
}

const DiagnosticsContext = createContext<DiagnosticsContextValue | null>(null);

export function DiagnosticsProvider({ children }: { children: ReactNode }) {
	const [entry, setEntry] = useState<DiagnosticEntry | null>(null);

	const appendLog = (line: string) => {
		setEntry((prev) => {
			if (!prev) return prev;
			return { ...prev, logs: [...prev.logs, line] };
		});
	};

	const value = useMemo(
		() => ({ entry, setEntry, appendLog }),
		[entry]
	);

	return <DiagnosticsContext.Provider value={value}>{children}</DiagnosticsContext.Provider>;
}

export function useDiagnostics(): DiagnosticsContextValue {
	const ctx = useContext(DiagnosticsContext);
	if (!ctx) throw new Error('useDiagnostics must be used within DiagnosticsProvider');
	return ctx;
}

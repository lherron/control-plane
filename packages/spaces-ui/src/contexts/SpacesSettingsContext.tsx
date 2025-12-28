import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export interface EditorPreferences {
	autosave: boolean;
	formatOnSave: boolean;
	markdownPreview: 'split' | 'tab';
}

export interface SpacesUiSettings {
	layerOverrides: Record<string, string>;
	editor: EditorPreferences;
	cleanupPolicy: 'keep' | 'hours' | 'always';
	cleanupHours: number;
}

interface SettingsContextValue {
	settings: SpacesUiSettings;
	setSettings: (next: SpacesUiSettings) => void;
	updateSettings: (partial: Partial<SpacesUiSettings>) => void;
	setLayerOverride: (spaceName: string, color: string | null) => void;
}

const DEFAULT_SETTINGS: SpacesUiSettings = {
	layerOverrides: {},
	editor: {
		autosave: true,
		formatOnSave: false,
		markdownPreview: 'split',
	},
	cleanupPolicy: 'keep',
	cleanupHours: 24,
};

const STORAGE_KEY = 'spaces-ui-settings';

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SpacesSettingsProvider({ children }: { children: ReactNode }) {
	const [settings, setSettingsState] = useState<SpacesUiSettings>(() => {
		const stored = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
		if (!stored) return DEFAULT_SETTINGS;
		try {
			return { ...DEFAULT_SETTINGS, ...(JSON.parse(stored) as SpacesUiSettings) };
		} catch {
			return DEFAULT_SETTINGS;
		}
	});

	useEffect(() => {
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
	}, [settings]);

	const updateSettings = (partial: Partial<SpacesUiSettings>) => {
		setSettingsState((prev) => ({ ...prev, ...partial }));
	};

	const setLayerOverride = (spaceName: string, color: string | null) => {
		setSettingsState((prev) => {
			const next = { ...prev.layerOverrides };
			if (color) {
				next[spaceName] = color;
			} else {
				delete next[spaceName];
			}
			return { ...prev, layerOverrides: next };
		});
	};

	const value = useMemo(
		() => ({
			settings,
			setSettings: setSettingsState,
			updateSettings,
			setLayerOverride,
		}),
		[settings]
	);

	return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSpacesSettings(): SettingsContextValue {
	const context = useContext(SettingsContext);
	if (!context) throw new Error('useSpacesSettings must be used within SpacesSettingsProvider');
	return context;
}

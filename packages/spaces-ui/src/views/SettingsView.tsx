import { useEffect, useState } from 'react';
import { Settings, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { getConfig, listSpaces, updateConfig } from '@/lib/api-client';
import { useSpacesSettings } from '@/contexts/SpacesSettingsContext';

export function SettingsView() {
	const { data: config, error, refetch } = useApiData(getConfig, { immediate: true });
	const { data: spaces } = useApiData(listSpaces, { immediate: true });
	const { settings, updateSettings, setLayerOverride } = useSpacesSettings();
	const { mutate: doUpdateConfig, isPending } = useApiMutation(updateConfig);

	const [catalogDir, setCatalogDir] = useState('');
	const [spacesDir, setSpacesDir] = useState('');
	const [tempDir, setTempDir] = useState('');
	const [claudePath, setClaudePath] = useState('');

	useEffect(() => {
		if (config) {
			setCatalogDir(config.catalogDir);
			setSpacesDir(config.spacesDir);
			setTempDir(config.tempDir);
			setClaudePath(config.claudePath ?? '');
		}
	}, [config]);

	return (
		<div className="space-y-6">
			<div>
				<h2 className="font-display text-2xl font-semibold">Settings</h2>
				<p className="text-sm text-muted-foreground">Configure paths and editor preferences.</p>
			</div>

			{error && <InlineError title="Failed to load config" message={error.message} onRetry={refetch} />}

			<div className="grid gap-4 lg:grid-cols-2">
				<div className="pane-surface">
					<div className="pane-header"><Settings className="w-4 h-4" /> Paths</div>
					<div className="p-4 space-y-3">
						<label className="text-xs uppercase tracking-wider text-muted-foreground">Catalog dir</label>
						<input value={catalogDir} onChange={(event) => setCatalogDir(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs font-mono" />
						<label className="text-xs uppercase tracking-wider text-muted-foreground">Spaces dir</label>
						<input value={spacesDir} onChange={(event) => setSpacesDir(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs font-mono" />
						<label className="text-xs uppercase tracking-wider text-muted-foreground">Temp dir</label>
						<input value={tempDir} onChange={(event) => setTempDir(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs font-mono" />
						<label className="text-xs uppercase tracking-wider text-muted-foreground">Claude path</label>
						<input value={claudePath} onChange={(event) => setClaudePath(event.target.value)} className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs font-mono" placeholder="claude" />
						<Button
							onClick={async () => {
								await doUpdateConfig({ catalogDir, spacesDir, tempDir, claudePath });
								refetch();
							}}
							disabled={isPending}
						>
							<Save className="w-4 h-4 mr-2" />
							Save config
						</Button>
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header">Layer Colors</div>
					<div className="p-4 space-y-3">
						{!spaces || spaces.length === 0 ? (
							<div className="text-xs text-muted-foreground">No spaces found.</div>
						) : (
							spaces.map((space) => (
								<div key={space.name} className="flex items-center justify-between gap-3">
									<span className="text-xs font-medium">{space.name}</span>
									<div className="flex items-center gap-2">
										<input
											type="color"
											value={settings.layerOverrides[space.name] ?? '#323232'}
											onChange={(event) => setLayerOverride(space.name, event.target.value)}
										/>
										<Button variant="ghost" size="xs" onClick={() => setLayerOverride(space.name, null)}>
											Reset
										</Button>
									</div>
								</div>
							))
						)}
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header">Editor Preferences</div>
					<div className="p-4 space-y-3 text-xs text-muted-foreground">
						<label className="flex items-center gap-2">
							<input
								type="checkbox"
								checked={settings.editor.autosave}
								onChange={(event) => updateSettings({ editor: { ...settings.editor, autosave: event.target.checked } })}
							/>
							Autosave
						</label>
						<label className="flex items-center gap-2">
							<input
								type="checkbox"
								checked={settings.editor.formatOnSave}
								onChange={(event) => updateSettings({ editor: { ...settings.editor, formatOnSave: event.target.checked } })}
							/>
							Format on save
						</label>
						<label className="flex items-center gap-2">
							<select
								value={settings.editor.markdownPreview}
								onChange={(event) => updateSettings({ editor: { ...settings.editor, markdownPreview: event.target.value as 'split' | 'tab' } })}
								className="px-2 py-1 rounded-md border border-border bg-muted/30 text-xs"
							>
								<option value="split">Split preview</option>
								<option value="tab">Tab preview</option>
							</select>
							Markdown preview
						</label>
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header">Temp Cleanup</div>
					<div className="p-4 space-y-3 text-xs text-muted-foreground">
						<select
							value={settings.cleanupPolicy}
							onChange={(event) => updateSettings({ cleanupPolicy: event.target.value as 'keep' | 'hours' | 'always' })}
							className="px-2 py-1 rounded-md border border-border bg-muted/30 text-xs"
						>
							<option value="keep">Keep outputs</option>
							<option value="hours">Keep for N hours</option>
							<option value="always">Auto-delete immediately</option>
						</select>
						{settings.cleanupPolicy === 'hours' && (
							<input
								type="number"
								min={1}
								value={settings.cleanupHours}
								onChange={(event) => updateSettings({ cleanupHours: Number(event.target.value) })}
								className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-xs"
							/>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

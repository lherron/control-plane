import { useState } from 'react';
import {
  BookOpen,
  Plug,
  Wrench,
  Plus,
  RefreshCw,
  Trash2,
  Pencil,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import {
  listCatalog,
  createCatalogEntry,
  updateCatalogEntry,
  deleteCatalogEntry,
  ApiError,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { CatalogEntry } from '@/types/api';

const tabs = [
  { key: 'skills', label: 'Skills', icon: BookOpen },
  { key: 'hooks', label: 'Hooks', icon: Plug },
  { key: 'tools', label: 'Tools', icon: Wrench },
] as const;

export function Catalog() {
  const [activeTab, setActiveTab] = useState<(typeof tabs)[number]['key']>('skills');
  const [editorState, setEditorState] = useState<null | { mode: 'create' | 'edit'; entry?: CatalogEntry }>(null);

  const { data, error, refetch, isRefetching } = useApiData(
    () => listCatalog(activeTab),
    { immediate: true }
  );

  const showUnavailable = error instanceof ApiError && error.isNotFound;

  const columns: Column<CatalogEntry>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (entry) => (
        <div className="space-y-1">
          <div className="font-medium">{entry.name}</div>
          {entry.kind !== 'hook' && 'description' in entry && (
            <div className="text-xs text-muted-foreground">{entry.description}</div>
          )}
          {entry.kind === 'hook' && (
            <div className="text-xs text-muted-foreground">{entry.events.join(', ')}</div>
          )}
          <div className="text-[10px] text-muted-foreground font-mono">{entry.id}</div>
        </div>
      ),
    },
    {
      key: 'usageCount',
      header: 'Usage',
      className: 'w-24',
      render: (entry) => <span className="font-mono text-xs">{entry.usageCount ?? 0}</span>,
    },
    {
      key: 'updatedAt',
      header: 'Updated',
      className: 'w-32',
      render: (entry) => (
        <span className="text-xs text-muted-foreground">
          {new Date(entry.updatedAt).toLocaleDateString()}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'w-24',
      render: (entry) => (
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="icon-sm" onClick={() => setEditorState({ mode: 'edit', entry })}>
            <Pencil className="w-4 h-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-status-error"
            onClick={async () => {
              await deleteCatalogEntry(activeTab, entry.id);
              refetch();
            }}
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex gap-2">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  'px-3 py-1.5 rounded-md border text-xs uppercase tracking-wider flex items-center gap-2',
                  activeTab === tab.key
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-muted/40'
                )}
              >
                <tab.icon className="w-4 h-4" />
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => setEditorState({ mode: 'create' })}>
            <Plus className="w-4 h-4 mr-2" />
            Add Entry
          </Button>
        </div>
      </div>

      {showUnavailable && (
        <div className="rounded-lg border border-status-warning/30 bg-status-warning/10 p-6 text-sm text-status-warning">
          Catalog endpoints are not available yet. Once enabled, this view will list shared skills, hooks, and tools.
        </div>
      )}

      {!showUnavailable && error && (
        <InlineError title="Failed to load catalog" message={error.message} onRetry={refetch} />
      )}

      {!showUnavailable && !error && (
        <DataTable
          columns={columns}
          data={data || []}
          keyExtractor={(entry) => entry.id}
          emptyMessage="No catalog entries yet."
        />
      )}

      {editorState && (
        <CatalogEditorModal
          activeKind={activeTab}
          state={editorState}
          onClose={() => setEditorState(null)}
          onSave={async (payload) => {
            if (editorState.mode === 'create') {
              await createCatalogEntry(activeTab, payload);
            } else if (editorState.entry) {
              await updateCatalogEntry(activeTab, editorState.entry.id, payload);
            }
            setEditorState(null);
            refetch();
          }}
        />
      )}
    </div>
  );
}

function CatalogEditorModal({
  activeKind,
  state,
  onClose,
  onSave,
}: {
  activeKind: 'skills' | 'hooks' | 'tools';
  state: { mode: 'create' | 'edit'; entry?: CatalogEntry };
  onClose: () => void;
  onSave: (payload: Partial<CatalogEntry>) => Promise<void>;
}) {
  const entry = state.entry;
  const [name, setName] = useState(entry?.name ?? '');
  const [description, setDescription] = useState(
    entry && 'description' in entry ? entry.description : ''
  );
  const [events, setEvents] = useState(
    entry && entry.kind === 'hook' ? entry.events.join(', ') : ''
  );
  const [schema, setSchema] = useState(
    entry && entry.kind === 'tool' ? JSON.stringify(entry.schema, null, 2) : '{ "type": "object" }'
  );
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setError(null);
    const payload: Partial<CatalogEntry> & {
      events?: string[];
      description?: string;
      schema?: Record<string, unknown>;
    } = { name };
    if (activeKind === 'hooks') {
      payload.kind = 'hook';
      payload.events = events.split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
    } else if (activeKind === 'skills') {
      payload.kind = 'skill';
      payload.description = description;
    } else {
      payload.kind = 'tool';
      payload.description = description;
      try {
        payload.schema = JSON.parse(schema || '{}');
      } catch (err) {
        setError('Schema must be valid JSON.');
        return;
      }
    }
    await onSave(payload);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-xl rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">{state.mode === 'create' ? 'Create' : 'Edit'} {activeKind}</h2>
            <p className="text-xs text-muted-foreground mt-1">Catalog entry</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium mb-2">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>
          {activeKind !== 'hooks' && (
            <div>
              <label className="block text-sm font-medium mb-2">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          )}
          {activeKind === 'hooks' && (
            <div>
              <label className="block text-sm font-medium mb-2">Events</label>
              <input
                value={events}
                onChange={(e) => setEvents(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}
          {activeKind === 'tools' && (
            <div>
              <label className="block text-sm font-medium mb-2">Schema (JSON)</label>
              <textarea
                value={schema}
                onChange={(e) => setSchema(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          {error && (
            <div className="rounded-md border border-status-error/30 bg-status-error/10 p-3 text-xs text-status-error">
              {error}
            </div>
          )}
        </div>
        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave}>Save</Button>
        </div>
      </div>
    </div>
  );
}

import { useState, useEffect, useMemo } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  FolderKanban,
  Activity,
  Radio,
  Link2,
  Settings,
  Trash2,
  Plus,
  Save,
  X,
  RefreshCw,
  Loader2,
  Terminal,
  ArrowUpRight,
  Code2,
  FileText,
  Wrench,
  Plug,
  ToggleRight,
  ToggleLeft,
  UploadCloud,
  DownloadCloud,
  FolderSync,
  AlertTriangle,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, type Column } from '@/components/ui/data-table';
import { CardSkeleton, TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { useToast } from '@/contexts/ToastContext';
import {
  getProjectDetail,
  updateProject,
  deleteProject,
  createBinding,
  deleteBinding,
  getProjectCode,
  createProjectCode,
  updateProjectCode,
  deleteProjectCode,
  enableProjectCode,
  disableProjectCode,
  materializeProject,
  dematerializeProject,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type {
  SessionRecord,
  Binding,
  PermissionPolicy,
  SessionBackendKind,
  SessionBackendConfig,
  ProjectCode,
  ProjectMaterializedManifest,
  ProjectDematerializeResponse,
} from '@/types/api';

// Polling interval for space data (30 seconds)
const POLLING_INTERVAL = 30000;

export function ProjectDetail() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<'sessions' | 'bindings' | 'settings' | 'code'>('sessions');
  const [isEditing, setIsEditing] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showAddBindingModal, setShowAddBindingModal] = useState(false);
  const [deleteBindingTarget, setDeleteBindingTarget] = useState<Binding | null>(null);

  // Fetch space details
  const { data: space, isLoading, error, refetch, isRefetching } = useApiData(
    () => getProjectDetail(projectId!),
    { pollingInterval: POLLING_INTERVAL, immediate: !!projectId }
  );

  // Mutations
  const { mutate: doUpdateSpace, isPending: isUpdating } = useApiMutation(
    (updates: Parameters<typeof updateProject>[1]) => updateProject(projectId!, updates)
  );

  const { mutate: doDeleteSpace, isPending: isDeleting } = useApiMutation(
    (_: void) => deleteProject(projectId!)
  );

  const { mutate: doCreateBinding, isPending: isCreatingBinding } = useApiMutation(createBinding);
  const { mutate: doDeleteBinding, isPending: isDeletingBinding } = useApiMutation(
    (bindingId: string) => deleteBinding(bindingId)
  );

  // Edit form state
  const [editForm, setEditForm] = useState({
    rootDir: '',
    backendKind: 'pi' as SessionBackendKind,
    model: '',
    provider: '',
    systemPrompt: '',
    codeSource: 'injected' as 'injected' | 'materialized',
    materializedDir: '',
    materializedCwd: 'project' as 'project' | 'materialized',
    playbackRecordingId: '',
    playbackSpeed: '',
    playbackMaxDelayMs: '',
    playbackLoop: false,
    policyMode: 'allow-all' as 'allow-all' | 'ask' | 'custom',
    allowTools: '',
  });

  const formatTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatRelativeTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);

    if (diffMins < 1) return 'just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return formatTime(timestamp);
  };

  const startEditing = () => {
    if (!space) return;
    const allowTools = space.permissionPolicy?.alwaysAllowTools ?? ['*'];
    const policyMode = allowTools.includes('*')
      ? 'allow-all'
      : allowTools.length === 0
        ? 'ask'
        : 'custom';
    setEditForm({
      rootDir: space.rootDir,
      backendKind: space.sessionBackend?.kind || 'pi',
      model: space.sessionBackend?.kind === 'pi' || space.sessionBackend?.kind === 'agent-sdk'
        ? space.sessionBackend.model || ''
        : '',
      provider: space.sessionBackend?.kind === 'pi' ? space.sessionBackend.provider || '' : '',
      systemPrompt: space.sessionBackend?.kind === 'pi' ? space.sessionBackend.systemPrompt || '' : '',
      codeSource: space.sessionBackend?.kind === 'pi'
        ? space.sessionBackend.codeSource || 'injected'
        : 'injected',
      materializedDir: space.sessionBackend?.kind === 'pi'
        ? space.sessionBackend.materializedDir || ''
        : '',
      materializedCwd: space.sessionBackend?.kind === 'pi'
        ? space.sessionBackend.materializedCwd || 'project'
        : 'project',
      playbackRecordingId: space.sessionBackend?.kind === 'playback'
        ? space.sessionBackend.recordingId
        : '',
      playbackSpeed: space.sessionBackend?.kind === 'playback' && space.sessionBackend.speed !== undefined
        ? String(space.sessionBackend.speed)
        : '',
      playbackMaxDelayMs: space.sessionBackend?.kind === 'playback' && space.sessionBackend.maxDelayMs !== undefined
        ? String(space.sessionBackend.maxDelayMs)
        : '',
      playbackLoop: space.sessionBackend?.kind === 'playback'
        ? !!space.sessionBackend.loop
        : false,
      policyMode,
      allowTools: allowTools.filter((tool) => tool !== '*').join(', '),
    });
    setIsEditing(true);
  };

  const handleSave = async () => {
    try {
      if (editForm.backendKind === 'playback' && !editForm.playbackRecordingId) {
        toast.error('Recording ID is required for playback sessions');
        return;
      }

      const parsedTools = editForm.allowTools
        .split(/[\n,]/)
        .map((tool) => tool.trim())
        .filter(Boolean);

      const permissionPolicy: PermissionPolicy = {
        alwaysAllowTools:
          editForm.policyMode === 'allow-all'
            ? ['*']
            : editForm.policyMode === 'ask'
              ? []
              : parsedTools,
      };

      let sessionBackend: SessionBackendConfig;
      switch (editForm.backendKind) {
        case 'pi':
          sessionBackend = {
            kind: 'pi',
            ...(editForm.model ? { model: editForm.model } : {}),
            ...(editForm.provider ? { provider: editForm.provider } : {}),
            ...(editForm.systemPrompt ? { systemPrompt: editForm.systemPrompt } : {}),
            ...(editForm.codeSource ? { codeSource: editForm.codeSource } : {}),
            ...(editForm.materializedDir ? { materializedDir: editForm.materializedDir } : {}),
            ...(editForm.materializedCwd ? { materializedCwd: editForm.materializedCwd } : {}),
          };
          break;
        case 'agent-sdk':
        case 'agent-sdk-session':
          sessionBackend = {
            kind: editForm.backendKind,
            ...(editForm.model
              ? { model: editForm.model as 'haiku' | 'sonnet' | 'opus' | 'opus-4-5' | 'inherit' }
              : {}),
          };
          break;
        case 'playback':
          sessionBackend = {
            kind: 'playback',
            recordingId: editForm.playbackRecordingId,
            ...(editForm.playbackSpeed ? { speed: Number(editForm.playbackSpeed) } : {}),
            ...(editForm.playbackMaxDelayMs ? { maxDelayMs: Number(editForm.playbackMaxDelayMs) } : {}),
            ...(editForm.playbackLoop ? { loop: true } : {}),
          };
          break;
        case 'mock':
        default:
          sessionBackend = { kind: 'mock' };
          break;
      }

      await doUpdateSpace({
        rootDir: editForm.rootDir,
        sessionBackend,
        permissionPolicy,
      });
      toast.success('Project updated');
      setIsEditing(false);
      refetch();
    } catch (err) {
      toast.error('Failed to update space', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDelete = async () => {
    try {
      await doDeleteSpace();
      toast.success('Project deleted');
      navigate('/spaces');
    } catch (err) {
      toast.error('Failed to delete space', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDeleteBinding = async () => {
    if (!deleteBindingTarget) return;
    try {
      await doDeleteBinding(deleteBindingTarget.bindingId);
      toast.success('Binding deleted');
      setDeleteBindingTarget(null);
      refetch();
    } catch (err) {
      toast.error('Failed to delete binding', err instanceof Error ? err.message : undefined);
    }
  };

  if (!projectId) {
    return (
      <div className="text-center py-12">
        <p className="text-muted-foreground">No space ID provided</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate('/spaces')}>
          Back to Projects
        </Button>
      </div>
    );
  }

  if (isLoading && !space) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <div className="w-8 h-8 bg-muted/50 rounded animate-pulse" />
          <div className="space-y-2">
            <div className="w-48 h-5 bg-muted/50 rounded animate-pulse" />
            <div className="w-64 h-4 bg-muted/50 rounded animate-pulse" />
          </div>
        </div>
        <div className="grid grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <CardSkeleton key={i} />
          ))}
        </div>
        <TableSkeleton rows={5} columns={4} />
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load space"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  if (!space) {
    return null;
  }

  const sessionColumns: Column<SessionRecord>[] = [
    {
      key: 'name',
      header: 'Session',
      render: (session) => (
        <div className="space-y-1">
          <Link
            to={`/sessions/${session.sessionId}`}
            className="font-medium hover:text-primary transition-colors flex items-center gap-1"
          >
            {session.name || session.sessionId}
            <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100" />
          </Link>
          <p className="text-xs font-mono text-muted-foreground">{session.sessionId}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (session) => (
        <StatusBadge status={session.status} pulse={session.status === 'active'} />
      ),
    },
    {
      key: 'runCount',
      header: 'Runs',
      render: (session) => (
        <span className="font-mono text-xs">{session.runCount ?? 0}</span>
      ),
    },
    {
      key: 'backendKind',
      header: 'Backend',
      render: (session) => (
        <span className="font-mono text-xs">{session.backendKind}</span>
      ),
    },
    {
      key: 'lastActivityAt',
      header: 'Last Activity',
      render: (session) => (
        <span className="text-xs text-muted-foreground">{formatRelativeTime(session.lastActivityAt)}</span>
      ),
    },
  ];

  const bindingColumns: Column<Binding>[] = [
    {
      key: 'bindingId',
      header: 'Binding ID',
      render: (binding) => (
        <span className="font-mono text-xs">{binding.bindingId}</span>
      ),
    },
    {
      key: 'gatewayId',
      header: 'Gateway',
      render: (binding) => (
        <span className="font-mono text-sm text-primary">{binding.gatewayId}</span>
      ),
    },
    {
      key: 'conversation.kind',
      header: 'Type',
      render: (binding) => (
        <span className={cn(
          'px-2 py-0.5 rounded text-xs font-medium',
          binding.conversation.kind === 'discord' && 'bg-indigo-500/10 text-indigo-400',
          binding.conversation.kind === 'terminal' && 'bg-green-500/10 text-green-400',
          binding.conversation.kind === 'web' && 'bg-blue-500/10 text-blue-400'
        )}>
          {binding.conversation.kind}
        </span>
      ),
    },
    {
      key: 'createdAt',
      header: 'Created',
      render: (binding) => (
        <span className="text-xs text-muted-foreground">{formatTime(binding.createdAt)}</span>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'w-10',
      render: (binding) => (
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-status-error"
          onClick={() => setDeleteBindingTarget(binding)}
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" asChild>
            <Link to="/projects">
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <FolderKanban className="w-5 h-5 text-primary" />
              <h1 className="text-xl font-semibold font-mono">{space.projectId}</h1>
            </div>
            <p className="text-sm text-muted-foreground mt-1">{space.rootDir}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-status-error hover:bg-status-error/10"
            onClick={() => setShowDeleteModal(true)}
          >
            <Trash2 className="w-4 h-4 mr-2" />
            Delete
          </Button>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <button
          onClick={() => setActiveTab('sessions')}
          className={cn(
            'rounded-lg border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            activeTab === 'sessions' ? 'border-primary/50' : 'border-border'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Radio className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Sessions</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono">{space.stats.totalSessions}</span>
            {space.stats.activeSessions > 0 && (
              <span className="text-sm text-status-healthy">
                {space.stats.activeSessions} active
              </span>
            )}
          </div>
        </button>

        <button
          onClick={() => setActiveTab('bindings')}
          className={cn(
            'rounded-lg border bg-card p-4 text-left transition-all hover:border-primary/30 hover:bg-accent/30',
            activeTab === 'bindings' ? 'border-primary/50' : 'border-border'
          )}
        >
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Link2 className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Bindings</span>
          </div>
          <span className="text-2xl font-bold font-mono">{space.stats.totalBindings}</span>
        </button>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Terminal className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Backend</span>
          </div>
          <span className="font-mono text-sm">{space.sessionBackend?.kind || 'default'}</span>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Activity className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Last Activity</span>
          </div>
          <span className="text-sm">
            {space.stats.lastActivity ? formatRelativeTime(space.stats.lastActivity) : '—'}
          </span>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <div className="flex gap-1">
          <button
            onClick={() => setActiveTab('sessions')}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'sessions'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            Sessions
            <span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
              {space.sessions.length}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('bindings')}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'bindings'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            Bindings
            <span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
              {space.bindings.length}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('code')}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'code'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            <Code2 className="w-4 h-4 inline mr-1" />
            Code
            <span className="ml-2 px-1.5 py-0.5 text-xs rounded-full bg-muted text-muted-foreground">
              {(space.code?.skills?.length ?? 0) +
                (space.code?.hooks?.length ?? 0) +
                (space.code?.tools?.length ?? 0)}
            </span>
          </button>
          <button
            onClick={() => { setActiveTab('settings'); if (!isEditing) startEditing(); }}
            className={cn(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors',
              activeTab === 'settings'
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            <Settings className="w-4 h-4 inline mr-1" />
            Settings
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'sessions' && (
        <div className="space-y-4">
          {space.sessions.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <Radio className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No sessions</h3>
              <p className="text-xs text-muted-foreground">
                Sessions will appear here when created for this space
              </p>
            </div>
          ) : (
            <DataTable
              columns={sessionColumns}
              data={space.sessions}
              keyExtractor={(s) => s.sessionId}
            />
          )}
        </div>
      )}

      {activeTab === 'bindings' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setShowAddBindingModal(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Add Binding
            </Button>
          </div>

          {space.bindings.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No bindings</h3>
              <p className="text-xs text-muted-foreground mb-4">
                Bind this space to gateway channels
              </p>
              <Button size="sm" onClick={() => setShowAddBindingModal(true)}>
                <Plus className="w-4 h-4 mr-2" />
                Add Binding
              </Button>
            </div>
          ) : (
            <DataTable
              columns={bindingColumns}
              data={space.bindings}
              keyExtractor={(b) => b.bindingId}
            />
          )}
        </div>
      )}

      {activeTab === 'code' && (
        <ProjectCodeTab
          projectId={space.projectId}
          sessionBackend={space.sessionBackend}
        />
      )}

      {activeTab === 'settings' && (
        <div className="max-w-2xl space-y-6">
          {/* Root Directory */}
          <div>
            <label className="block text-sm font-medium mb-2">Root Directory</label>
            <input
              type="text"
              value={editForm.rootDir}
              onChange={(e) => setEditForm({ ...editForm, rootDir: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              disabled={!isEditing}
            />
          </div>

          {/* Backend Kind */}
          <div>
            <label className="block text-sm font-medium mb-2">Session Backend</label>
            <select
              value={editForm.backendKind}
              onChange={(e) => setEditForm({ ...editForm, backendKind: e.target.value as SessionBackendKind })}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              disabled={!isEditing}
            >
              <option value="pi">pi</option>
              <option value="agent-sdk">agent-sdk</option>
              <option value="agent-sdk-session">agent-sdk-session</option>
              <option value="mock">mock</option>
              <option value="playback">playback</option>
            </select>
          </div>

          {editForm.backendKind === 'pi' && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-2">Model</label>
                  <input
                    type="text"
                    value={editForm.model}
                    onChange={(e) => setEditForm({ ...editForm, model: e.target.value })}
                    placeholder="claude-sonnet-4-20250514"
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                    disabled={!isEditing}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">Provider</label>
                  <input
                    type="text"
                    value={editForm.provider}
                    onChange={(e) => setEditForm({ ...editForm, provider: e.target.value })}
                    placeholder="anthropic"
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                    disabled={!isEditing}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-2">Code Source</label>
                  <select
                    value={editForm.codeSource}
                    onChange={(e) => setEditForm({ ...editForm, codeSource: e.target.value as 'injected' | 'materialized' })}
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
                    disabled={!isEditing}
                  >
                    <option value="injected">injected</option>
                    <option value="materialized">materialized</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">Materialized CWD</label>
                  <select
                    value={editForm.materializedCwd}
                    onChange={(e) => setEditForm({ ...editForm, materializedCwd: e.target.value as 'project' | 'materialized' })}
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
                    disabled={!isEditing}
                  >
                    <option value="project">project</option>
                    <option value="materialized">materialized</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium mb-2">Materialized Directory</label>
                <input
                  type="text"
                  value={editForm.materializedDir}
                  onChange={(e) => setEditForm({ ...editForm, materializedDir: e.target.value })}
                  placeholder="/path/to/materialized"
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                  disabled={!isEditing}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Leave empty to use the default materialized path in the state dir.
                </p>
              </div>

              {/* System Prompt */}
              <div>
                <label className="block text-sm font-medium mb-2">System Prompt</label>
                <textarea
                  value={editForm.systemPrompt}
                  onChange={(e) => setEditForm({ ...editForm, systemPrompt: e.target.value })}
                  placeholder="Optional system prompt for sessions..."
                  rows={4}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring resize-none"
                  disabled={!isEditing}
                />
              </div>
            </>
          )}

          {(editForm.backendKind === 'agent-sdk' || editForm.backendKind === 'agent-sdk-session') && (
            <div>
              <label className="block text-sm font-medium mb-2">Model</label>
              <select
                value={editForm.model}
                onChange={(e) => setEditForm({ ...editForm, model: e.target.value })}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
                disabled={!isEditing}
              >
                <option value="">inherit</option>
                <option value="haiku">haiku</option>
                <option value="sonnet">sonnet</option>
                <option value="opus">opus</option>
                <option value="opus-4-5">opus-4-5</option>
              </select>
            </div>
          )}

          {editForm.backendKind === 'playback' && (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-2">Recording ID</label>
                <input
                  type="text"
                  value={editForm.playbackRecordingId}
                  onChange={(e) => setEditForm({ ...editForm, playbackRecordingId: e.target.value })}
                  placeholder="recording-123"
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                  disabled={!isEditing}
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-2">Speed</label>
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    value={editForm.playbackSpeed}
                    onChange={(e) => setEditForm({ ...editForm, playbackSpeed: e.target.value })}
                    placeholder="1"
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                    disabled={!isEditing}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">Max Delay (ms)</label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    value={editForm.playbackMaxDelayMs}
                    onChange={(e) => setEditForm({ ...editForm, playbackMaxDelayMs: e.target.value })}
                    placeholder="0"
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                    disabled={!isEditing}
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={editForm.playbackLoop}
                  onChange={(e) => setEditForm({ ...editForm, playbackLoop: e.target.checked })}
                  disabled={!isEditing}
                />
                Loop playback
              </label>
            </div>
          )}

          {/* Tool Policy */}
          <div>
            <label className="block text-sm font-medium mb-2">Tool Policy</label>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {(['allow-all', 'ask', 'custom'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setEditForm({ ...editForm, policyMode: mode })}
                  disabled={!isEditing}
                  className={cn(
                    'px-3 py-2 rounded-md border text-xs uppercase tracking-wider transition-colors',
                    editForm.policyMode === mode
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:bg-muted/30'
                  )}
                >
                  {mode === 'allow-all' ? 'Allow All' : mode === 'ask' ? 'Ask' : 'Custom'}
                </button>
              ))}
            </div>

            {editForm.policyMode === 'custom' && (
              <div className="mt-3 space-y-2">
                <textarea
                  value={editForm.allowTools}
                  onChange={(e) => setEditForm({ ...editForm, allowTools: e.target.value })}
                  placeholder="tool-a, tool-b"
                  rows={3}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono resize-none"
                  disabled={!isEditing}
                />
                <p className="text-xs text-muted-foreground">
                  Comma or newline separated allowlist. Leave empty to require approval for all tools.
                </p>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-4 border-t border-border">
            {isEditing ? (
              <>
                <Button variant="outline" onClick={() => setIsEditing(false)}>
                  <X className="w-4 h-4 mr-2" />
                  Cancel
                </Button>
                <Button onClick={handleSave} disabled={isUpdating}>
                  {isUpdating ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4 mr-2" />
                  )}
                  Save Changes
                </Button>
              </>
            ) : (
              <Button onClick={startEditing}>
                <Settings className="w-4 h-4 mr-2" />
                Edit Settings
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Delete Project Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={() => setShowDeleteModal(false)} />
          <div className="relative w-full max-w-md rounded-lg border border-status-error/30 bg-card shadow-xl">
            <div className="p-6">
              <h2 className="text-lg font-semibold text-status-error">Delete Project</h2>
              <p className="text-sm text-muted-foreground mt-2">
                Are you sure you want to delete <span className="font-mono text-foreground">{space.projectId}</span>?
                This action cannot be undone.
              </p>
              {space.sessions.length > 0 && (
                <p className="text-sm text-status-warning mt-2">
                  This space has {space.sessions.length} session(s) that will be orphaned.
                </p>
              )}
            </div>
            <div className="p-6 border-t border-border flex justify-end gap-3">
              <Button variant="outline" onClick={() => setShowDeleteModal(false)}>Cancel</Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={isDeleting}
              >
                {isDeleting ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4 mr-2" />
                )}
                Delete Project
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Binding Modal */}
      {deleteBindingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={() => setDeleteBindingTarget(null)} />
          <div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
            <div className="p-6">
              <h2 className="text-lg font-semibold">Delete Binding</h2>
              <p className="text-sm text-muted-foreground mt-2">
                Are you sure you want to delete binding{' '}
                <span className="font-mono text-foreground">{deleteBindingTarget.bindingId}</span>?
              </p>
            </div>
            <div className="p-6 border-t border-border flex justify-end gap-3">
              <Button variant="outline" onClick={() => setDeleteBindingTarget(null)}>Cancel</Button>
              <Button
                variant="destructive"
                onClick={handleDeleteBinding}
                disabled={isDeletingBinding}
              >
                {isDeletingBinding ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4 mr-2" />
                )}
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Add Binding Modal - simplified for now */}
      {showAddBindingModal && (
        <AddBindingModal
          projectId={space.projectId}
          onClose={() => setShowAddBindingModal(false)}
          onCreate={async (binding) => {
            try {
              await doCreateBinding(binding);
              toast.success('Binding created');
              setShowAddBindingModal(false);
              refetch();
            } catch (err) {
              toast.error('Failed to create binding', err instanceof Error ? err.message : undefined);
            }
          }}
          isCreating={isCreatingBinding}
        />
      )}
    </div>
  );
}

function ProjectCodeTab({
  projectId,
  sessionBackend,
}: {
  projectId: string;
  sessionBackend?: SessionBackendConfig;
}) {
  const toast = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | ProjectCode['kind']>('all');
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [editorState, setEditorState] = useState<null | {
    mode: 'create' | 'edit';
    kind: ProjectCode['kind'];
    entry?: ProjectCode;
  }>(null);
  const [resourcesEntry, setResourcesEntry] = useState<ProjectCode | null>(null);

  const { data: code, isLoading, error, refetch, isRefetching } = useApiData(
    () => getProjectCode(projectId),
    { pollingInterval: POLLING_INTERVAL, immediate: !!projectId }
  );

  const initialMaterializedDir =
    sessionBackend && sessionBackend.kind === 'pi' ? sessionBackend.materializedDir || '' : '';
  const [materializeDirOverride, setMaterializeDirOverride] = useState(initialMaterializedDir);
  const [deleteMissing, setDeleteMissing] = useState(true);
  const [lastManifest, setLastManifest] = useState<ProjectMaterializedManifest | null>(null);
  const [lastDematerialize, setLastDematerialize] = useState<ProjectDematerializeResponse | null>(null);

  useEffect(() => {
    if (sessionBackend && sessionBackend.kind === 'pi') {
      setMaterializeDirOverride(sessionBackend.materializedDir || '');
    }
  }, [sessionBackend]);

  const { mutate: doCreateCode, isPending: isCreating } = useApiMutation(
    (payload: Parameters<typeof createProjectCode>[1]) => createProjectCode(projectId, payload)
  );
  const { mutate: doUpdateCode, isPending: isUpdating } = useApiMutation(
    (args: { codeId: string; payload: Parameters<typeof updateProjectCode>[2] }) =>
      updateProjectCode(projectId, args.codeId, args.payload)
  );
  const { mutate: doDeleteCode } = useApiMutation(
    (codeId: string) => deleteProjectCode(projectId, codeId)
  );
  const { mutate: doEnableCode } = useApiMutation(
    (codeId: string) => enableProjectCode(projectId, codeId)
  );
  const { mutate: doDisableCode } = useApiMutation(
    (codeId: string) => disableProjectCode(projectId, codeId)
  );
  const { mutate: doMaterialize, isPending: isMaterializing } = useApiMutation(
    (options: Parameters<typeof materializeProject>[1]) => materializeProject(projectId, options)
  );
  const { mutate: doDematerialize, isPending: isDematerializing } = useApiMutation(
    (options: Parameters<typeof dematerializeProject>[1]) => dematerializeProject(projectId, options)
  );

  const filtered = useMemo(() => {
    if (!code) return { skills: [], hooks: [], tools: [] };
    const matches = (entry: ProjectCode) => {
      if (!searchQuery) return true;
      const query = searchQuery.toLowerCase();
      return entry.name.toLowerCase().includes(query) ||
        (entry.kind === 'skill' && entry.description.toLowerCase().includes(query)) ||
        (entry.kind === 'tool' && entry.description.toLowerCase().includes(query)) ||
        (entry.kind === 'hook' && entry.events.join(',').toLowerCase().includes(query));
    };
    return {
      skills: code.skills.filter(matches),
      hooks: code.hooks.filter(matches),
      tools: code.tools.filter(matches),
    };
  }, [code, searchQuery]);

  const totalCount = (code?.skills.length ?? 0) + (code?.hooks.length ?? 0) + (code?.tools.length ?? 0);

  const handleToggleEnabled = async (entry: ProjectCode) => {
    try {
      if (entry.enabled) {
        await doDisableCode(entry.codeId);
      } else {
        await doEnableCode(entry.codeId);
      }
      toast.success(`Code ${entry.enabled ? 'disabled' : 'enabled'}`);
      refetch();
    } catch (err) {
      toast.error('Failed to update code', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDelete = async (entry: ProjectCode) => {
    try {
      await doDeleteCode(entry.codeId);
      toast.success('Code deleted');
      refetch();
    } catch (err) {
      toast.error('Failed to delete code', err instanceof Error ? err.message : undefined);
    }
  };

  const handleMaterialize = async () => {
    try {
      const result = await doMaterialize({
        outputDir: materializeDirOverride || undefined,
      });
      if (result) {
        setLastManifest(result.manifest);
        toast.success('Unpacked to materialized directory');
      }
    } catch (err) {
      toast.error('Failed to unpack', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDematerialize = async () => {
    try {
      const result = await doDematerialize({
        inputDir: materializeDirOverride || undefined,
        deleteMissing,
        actor: 'admin-ui',
      });
      if (result) {
        setLastDematerialize(result);
        toast.success('Packed back to control plane');
        refetch();
      }
    } catch (err) {
      toast.error('Failed to pack', err instanceof Error ? err.message : undefined);
    }
  };

  if (isLoading && !code) {
    return (
      <div className="space-y-4">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load space code"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[2fr_1fr] gap-6">
      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-card p-4 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Code2 className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-semibold">Project Code</h3>
                <span className="text-xs text-muted-foreground">({totalCount})</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Skills, hooks, and tools persisted for this space.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
                <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
                Refresh
              </Button>
              <div className="relative">
                <Button size="sm" onClick={() => setShowAddMenu(!showAddMenu)}>
                  <Plus className="w-4 h-4 mr-2" />
                  Add Code
                </Button>
                {showAddMenu && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowAddMenu(false)} />
                    <div className="absolute right-0 mt-2 w-44 rounded-md border border-border bg-popover shadow-lg z-20">
                      <button
                        className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
                        onClick={() => {
                          setShowAddMenu(false);
                          setEditorState({ mode: 'create', kind: 'skill' });
                        }}
                      >
                        <FileText className="w-4 h-4" />
                        Skill
                      </button>
                      <button
                        className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
                        onClick={() => {
                          setShowAddMenu(false);
                          setEditorState({ mode: 'create', kind: 'hook' });
                        }}
                      >
                        <Plug className="w-4 h-4" />
                        Hook
                      </button>
                      <button
                        className="w-full px-3 py-2 text-sm flex items-center gap-2 hover:bg-muted"
                        onClick={() => {
                          setShowAddMenu(false);
                          setEditorState({ mode: 'create', kind: 'tool' });
                        }}
                      >
                        <Wrench className="w-4 h-4" />
                        Tool
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="flex-1">
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search code by name, description, or events..."
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
            <div className="flex items-center gap-2">
              {(['all', 'skill', 'hook', 'tool'] as const).map((kind) => (
                <button
                  key={kind}
                  onClick={() => setFilterKind(kind)}
                  className={cn(
                    'px-3 py-1.5 rounded-md text-xs uppercase tracking-wider border transition-colors',
                    filterKind === kind
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:bg-muted/40'
                  )}
                >
                  {kind === 'all' ? 'All' : kind}
                </button>
              ))}
            </div>
          </div>
        </div>

        {(filterKind === 'all' || filterKind === 'skill') && (
          <CodeSection
            title="Skills"
            icon={FileText}
            entries={filtered.skills}
            onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'skill', entry })}
            onToggle={handleToggleEnabled}
            onDelete={handleDelete}
            onViewResources={(entry) => setResourcesEntry(entry)}
          />
        )}
        {(filterKind === 'all' || filterKind === 'hook') && (
          <CodeSection
            title="Hooks"
            icon={Plug}
            entries={filtered.hooks}
            onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'hook', entry })}
            onToggle={handleToggleEnabled}
            onDelete={handleDelete}
          />
        )}
        {(filterKind === 'all' || filterKind === 'tool') && (
          <CodeSection
            title="Tools"
            icon={Wrench}
            entries={filtered.tools}
            onEdit={(entry) => setEditorState({ mode: 'edit', kind: 'tool', entry })}
            onToggle={handleToggleEnabled}
            onDelete={handleDelete}
          />
        )}
      </div>

      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-card p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-muted-foreground">
              <FolderSync className="w-4 h-4 text-primary" />
              <span className="text-xs uppercase tracking-wider">Dev Loop</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Sparkles className="w-3 h-3" />
              Materialize / Pack
            </div>
          </div>

          <div>
            <label className="block text-xs uppercase tracking-wider text-muted-foreground mb-2">Materialized Dir</label>
            <input
              type="text"
              value={materializeDirOverride}
              onChange={(e) => setMaterializeDirOverride(e.target.value)}
              placeholder="Optional override"
              className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={deleteMissing}
              onChange={(e) => setDeleteMissing(e.target.checked)}
            />
            Delete missing entries on pack
          </label>

          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" size="sm" onClick={handleMaterialize} disabled={isMaterializing}>
              {isMaterializing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <DownloadCloud className="w-4 h-4" />
              )}
              Unpack
            </Button>
            <Button size="sm" onClick={handleDematerialize} disabled={isDematerializing}>
              {isDematerializing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <UploadCloud className="w-4 h-4" />
              )}
              Pack
            </Button>
          </div>

          {lastManifest && (
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
              <div className="flex items-center justify-between text-muted-foreground">
                <span>Last unpack</span>
                <span className="font-mono">{formatShortDate(lastManifest.generatedAt)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Entries</span>
                <span className="font-mono">{lastManifest.entries.length}</span>
              </div>
              {lastManifest.systemPromptHash && (
                <div className="flex items-center justify-between">
                  <span>System Prompt</span>
                  <span className="font-mono">{shortHash(lastManifest.systemPromptHash)}</span>
                </div>
              )}
            </div>
          )}

          {lastDematerialize && (
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-2">
              <div className="flex items-center justify-between text-muted-foreground">
                <span>Last pack</span>
                <span className="font-mono">manifest.json</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-muted-foreground">Created</span>
                  <div className="font-mono">{lastDematerialize.created.length}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Updated</span>
                  <div className="font-mono">{lastDematerialize.updated.length}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Deleted</span>
                  <div className="font-mono">{lastDematerialize.deleted.length}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Unchanged</span>
                  <div className="font-mono">{lastDematerialize.unchanged.length}</div>
                </div>
              </div>
              {lastDematerialize.systemPromptUpdated && (
                <div className="flex items-center gap-2 text-status-warning">
                  <AlertTriangle className="w-3 h-3" />
                  System prompt updated
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {editorState && (
        <CodeEditorModal
          projectId={projectId}
          state={editorState}
          onClose={() => setEditorState(null)}
          onCreate={async (payload) => {
            try {
              const result = await doCreateCode(payload);
              if (result?.success) {
                toast.success('Code created');
                setEditorState(null);
                refetch();
              }
            } catch (err) {
              toast.error('Failed to create code', err instanceof Error ? err.message : undefined);
            }
          }}
          onUpdate={async (codeId, payload) => {
            try {
              const result = await doUpdateCode({ codeId, payload });
              if (result?.success) {
                toast.success('Code updated');
                setEditorState(null);
                refetch();
              }
            } catch (err) {
              toast.error('Failed to update code', err instanceof Error ? err.message : undefined);
            }
          }}
          isSubmitting={isCreating || isUpdating}
        />
      )}

      {resourcesEntry && resourcesEntry.kind === 'skill' && (
        <SkillResourcesModal
          entry={resourcesEntry}
          onClose={() => setResourcesEntry(null)}
        />
      )}
    </div>
  );
}

function CodeSection({
  title,
  icon: Icon,
  entries,
  onEdit,
  onToggle,
  onDelete,
  onViewResources,
}: {
  title: string;
  icon: typeof FileText;
  entries: ProjectCode[];
  onEdit: (entry: ProjectCode) => void;
  onToggle: (entry: ProjectCode) => void;
  onDelete: (entry: ProjectCode) => void;
  onViewResources?: (entry: ProjectCode) => void;
}) {
  if (!entries || entries.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-card p-6 text-center text-sm text-muted-foreground">
        <Icon className="w-5 h-5 mx-auto mb-2" />
        No {title.toLowerCase()} configured
      </div>
    );
  }

  const columns: Column<ProjectCode>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (entry) => (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="font-medium">{entry.name}</span>
            <OriginBadge entry={entry} />
          </div>
          <div className="text-xs text-muted-foreground">
            {entry.kind === 'hook'
              ? entry.events.join(', ')
              : entry.description}
          </div>
          <div className="text-[10px] text-muted-foreground font-mono">
            {entry.codeId} · {shortHash(entry.contentHash)}
          </div>
        </div>
      ),
    },
    {
      key: 'priority',
      header: 'Priority',
      className: 'w-20',
      render: (entry) => <span className="font-mono text-xs">{entry.priority}</span>,
    },
    {
      key: 'updatedAt',
      header: 'Updated',
      className: 'w-28',
      render: (entry) => (
        <span className="text-xs text-muted-foreground">
          {formatShortDate(entry.updatedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'w-40',
      render: (entry) => (
        <div className="flex items-center justify-end gap-2">
          {entry.kind === 'skill' && entry.resources && entry.resources.length > 0 && onViewResources && (
            <Button
              variant="outline"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onViewResources(entry);
              }}
            >
              Resources
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={(e) => {
              e.stopPropagation();
              onToggle(entry);
            }}
          >
            {entry.enabled ? (
              <ToggleRight className="w-4 h-4 text-status-healthy" />
            ) : (
              <ToggleLeft className="w-4 h-4 text-muted-foreground" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(entry);
            }}
          >
            <Wrench className="w-4 h-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-status-error"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(entry);
            }}
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="px-4 py-3 border-b border-border flex items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
        <Icon className="w-4 h-4 text-primary" />
        {title}
        <span className="ml-auto text-[10px] text-muted-foreground">{entries.length}</span>
      </div>
      <DataTable
        columns={columns}
        data={entries}
        keyExtractor={(entry) => entry.codeId}
      />
    </div>
  );
}

function OriginBadge({ entry }: { entry: ProjectCode }) {
  const catalogId =
    entry.kind === 'skill'
      ? entry.skillId
      : entry.kind === 'hook'
        ? entry.hookId
        : entry.toolId;
  const label = catalogId ? 'catalog' : 'inline';
  return (
    <span
      className={cn(
        'px-2 py-0.5 rounded text-[10px] uppercase tracking-wider',
        catalogId ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
      )}
      title={catalogId || 'inline'}
    >
      {label}
    </span>
  );
}

function CodeEditorModal({
  projectId,
  state,
  onClose,
  onCreate,
  onUpdate,
  isSubmitting,
}: {
  projectId: string;
  state: { mode: 'create' | 'edit'; kind: ProjectCode['kind']; entry?: ProjectCode };
  onClose: () => void;
  onCreate: (payload: Parameters<typeof createProjectCode>[1]) => void;
  onUpdate: (codeId: string, payload: Parameters<typeof updateProjectCode>[2]) => void;
  isSubmitting: boolean;
}) {
  const initial = state.entry;
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(
    initial && (initial.kind === 'skill' || initial.kind === 'tool') ? initial.description : ''
  );
  const [events, setEvents] = useState(
    initial?.kind === 'hook' ? initial.events.join(', ') : ''
  );
  const [schemaText, setSchemaText] = useState(
    initial?.kind === 'tool' ? JSON.stringify(initial.schema, null, 2) : '{\n  "type": "object"\n}'
  );
  const [content, setContent] = useState(
    initial
      ? initial.kind === 'skill'
        ? initial.markdown
        : initial.typescript
      : state.kind === 'skill'
        ? `---\nname: ${name || 'new-skill'}\ndescription: ${description || 'Skill description'}\n---\n\n# ${name || 'New Skill'}\n`
        : 'export default function() {\n\t// TODO\n}\n'
  );
  const [priority, setPriority] = useState(initial?.priority ?? 0);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [catalogId, setCatalogId] = useState(
    initial?.kind === 'skill'
      ? initial.skillId ?? ''
      : initial?.kind === 'hook'
        ? initial.hookId ?? ''
        : initial?.kind === 'tool'
          ? initial.toolId ?? ''
          : ''
  );
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = () => {
    setError(null);
    const actor = 'admin-ui';
    if (!name.trim()) {
      setError('Name is required.');
      return;
    }

    if (state.kind === 'tool') {
      try {
        JSON.parse(schemaText);
      } catch (err) {
        setError('Tool schema must be valid JSON.');
        return;
      }
    }

    if (state.mode === 'create') {
      const payload = buildCreatePayload({
        kind: state.kind,
        name,
        description,
        events,
        schemaText,
        content,
        priority,
        enabled,
        catalogId,
        actor,
      });
      onCreate(payload);
      return;
    }

    if (!initial) return;
    const payload = buildUpdatePayload({
      kind: state.kind,
      name,
      description,
      events,
      schemaText,
      content,
      priority,
      enabled,
      catalogId,
      actor,
    });
    onUpdate(initial.codeId, payload);
  };

  const label = state.mode === 'create' ? 'Create' : 'Edit';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-3xl rounded-lg border border-border bg-card shadow-xl max-h-[90vh] overflow-hidden">
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">{label} {state.kind}</h2>
            <p className="text-xs text-muted-foreground mt-1">
              {projectId} · {state.kind === 'skill' ? 'SKILL.md' : 'TypeScript module'}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="p-6 space-y-4 overflow-y-auto max-h-[70vh]">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Priority</label>
              <input
                type="number"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          </div>

          {(state.kind === 'skill' || state.kind === 'tool') && (
            <div>
              <label className="block text-sm font-medium mb-2">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          )}

          {state.kind === 'hook' && (
            <div>
              <label className="block text-sm font-medium mb-2">Events</label>
              <input
                value={events}
                onChange={(e) => setEvents(e.target.value)}
                placeholder="tool_call, tool_result"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          {state.kind === 'tool' && (
            <div>
              <label className="block text-sm font-medium mb-2">Schema (JSON)</label>
              <textarea
                value={schemaText}
                onChange={(e) => setSchemaText(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium mb-2">
              {state.kind === 'skill' ? 'SKILL.md' : 'TypeScript'}
            </label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={10}
              className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">Catalog ID (optional)</label>
              <input
                value={catalogId}
                onChange={(e) => setCatalogId(e.target.value)}
                placeholder="catalog-id"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Set to promote an inline entry into the catalog.
              </p>
            </div>
            <div className="flex items-center gap-3 pt-7">
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                Enabled
              </label>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-md border border-status-error/30 bg-status-error/10 text-status-error text-sm">
              {error}
            </div>
          )}
        </div>

        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {state.mode === 'create' ? 'Create' : 'Save'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SkillResourcesModal({
  entry,
  onClose,
}: {
  entry: ProjectCode;
  onClose: () => void;
}) {
  if (entry.kind !== 'skill') return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Skill Resources</h2>
            <p className="text-xs text-muted-foreground mt-1">{entry.name}</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="p-6 space-y-3">
          {entry.resources && entry.resources.length > 0 ? (
            <div className="space-y-2">
              {entry.resources.map((resource) => (
                <div key={resource.path} className="rounded-md border border-border bg-muted/30 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono">{resource.path}</span>
                    <span className="text-muted-foreground">{resource.sizeBytes}b</span>
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-1">
                    {shortHash(resource.contentHash)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No resources tracked for this skill.</p>
          )}
          <p className="text-xs text-muted-foreground">
            Edit resources by unpacking the space and updating files in the materialized directory.
          </p>
        </div>
        <div className="p-6 border-t border-border flex justify-end">
          <Button variant="outline" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}

function buildCreatePayload(input: {
  kind: ProjectCode['kind'];
  name: string;
  description: string;
  events: string;
  schemaText: string;
  content: string;
  priority: number;
  enabled: boolean;
  catalogId: string;
  actor: string;
}) {
  const base = {
    name: input.name.trim(),
    enabled: input.enabled,
    priority: input.priority,
    actor: input.actor,
  };
  if (input.kind === 'skill') {
    return {
      kind: 'skill' as const,
      ...base,
      description: input.description.trim() || 'Skill',
      markdown: input.content,
      ...(input.catalogId ? { skillId: input.catalogId } : {}),
    };
  }
  if (input.kind === 'hook') {
    return {
      kind: 'hook' as const,
      ...base,
      events: input.events.split(/[,\\n]/).map((v) => v.trim()).filter(Boolean),
      typescript: input.content,
      ...(input.catalogId ? { hookId: input.catalogId } : {}),
    };
  }
  return {
    kind: 'tool' as const,
    ...base,
    description: input.description.trim() || 'Tool',
    schema: JSON.parse(input.schemaText || '{}'),
    typescript: input.content,
    ...(input.catalogId ? { toolId: input.catalogId } : {}),
  };
}

function buildUpdatePayload(input: {
  kind: ProjectCode['kind'];
  name: string;
  description: string;
  events: string;
  schemaText: string;
  content: string;
  priority: number;
  enabled: boolean;
  catalogId: string;
  actor: string;
}) {
  const base = {
    name: input.name.trim(),
    enabled: input.enabled,
    priority: input.priority,
    actor: input.actor,
  };
  if (input.kind === 'skill') {
    return {
      ...base,
      description: input.description.trim() || 'Skill',
      markdown: input.content,
      ...(input.catalogId ? { skillId: input.catalogId } : {}),
    };
  }
  if (input.kind === 'hook') {
    return {
      ...base,
      events: input.events.split(/[,\\n]/).map((v) => v.trim()).filter(Boolean),
      typescript: input.content,
      ...(input.catalogId ? { hookId: input.catalogId } : {}),
    };
  }
  return {
    ...base,
    description: input.description.trim() || 'Tool',
    schema: JSON.parse(input.schemaText || '{}'),
    typescript: input.content,
    ...(input.catalogId ? { toolId: input.catalogId } : {}),
  };
}

function shortHash(hash: string) {
  if (!hash) return '';
  return hash.length > 12 ? `${hash.slice(0, 8)}…${hash.slice(-4)}` : hash;
}

function formatShortDate(value: string | number) {
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// Add Binding Modal Component
function AddBindingModal({
  projectId,
  onClose,
  onCreate,
  isCreating,
}: {
  projectId: string;
  onClose: () => void;
  onCreate: (binding: Omit<Binding, 'bindingId' | 'createdAt'>) => void;
  isCreating: boolean;
}) {
  const [gatewayId, setGatewayId] = useState('');
  const [kind, setKind] = useState<'discord' | 'terminal' | 'web'>('discord');
  const [channelId, setChannelId] = useState('');

  const handleSubmit = () => {
    onCreate({
      projectId,
      gatewayId,
      conversation: {
        kind,
        channelId: channelId || undefined,
      },
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6 border-b border-border">
          <h2 className="text-lg font-semibold">Add Binding</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Bind <span className="font-mono text-primary">{projectId}</span> to a gateway channel
          </p>
        </div>

        <div className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium mb-2">Gateway ID</label>
            <input
              type="text"
              value={gatewayId}
              onChange={(e) => setGatewayId(e.target.value)}
              placeholder="discord-main"
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">Conversation Type</label>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as 'discord' | 'terminal' | 'web')}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="discord">Discord</option>
              <option value="terminal">Terminal</option>
              <option value="web">Web</option>
            </select>
          </div>

          {kind === 'discord' && (
            <div>
              <label className="block text-sm font-medium mb-2">Channel ID</label>
              <input
                type="text"
                value={channelId}
                onChange={(e) => setChannelId(e.target.value)}
                placeholder="123456789012345678"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>
          )}
        </div>

        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={!gatewayId || isCreating}>
            {isCreating ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Plus className="w-4 h-4 mr-2" />
            )}
            Create Binding
          </Button>
        </div>
      </div>
    </div>
  );
}

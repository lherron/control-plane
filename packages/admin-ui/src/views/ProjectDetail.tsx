import { useState } from 'react';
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
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { SessionRecord, Binding, PermissionPolicy } from '@/types/api';

// Polling interval for project data (30 seconds)
const POLLING_INTERVAL = 30000;

export function ProjectDetail() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<'sessions' | 'bindings' | 'settings'>('sessions');
  const [isEditing, setIsEditing] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showAddBindingModal, setShowAddBindingModal] = useState(false);
  const [deleteBindingTarget, setDeleteBindingTarget] = useState<Binding | null>(null);

  // Fetch project details
  const { data: project, isLoading, error, refetch, isRefetching } = useApiData(
    () => getProjectDetail(projectId!),
    { pollingInterval: POLLING_INTERVAL, immediate: !!projectId }
  );

  // Mutations
  const { mutate: doUpdateProject, isPending: isUpdating } = useApiMutation(
    (updates: Parameters<typeof updateProject>[1]) => updateProject(projectId!, updates)
  );

  const { mutate: doDeleteProject, isPending: isDeleting } = useApiMutation(
    (_: void) => deleteProject(projectId!)
  );

  const { mutate: doCreateBinding, isPending: isCreatingBinding } = useApiMutation(createBinding);
  const { mutate: doDeleteBinding, isPending: isDeletingBinding } = useApiMutation(
    (bindingId: string) => deleteBinding(bindingId)
  );

  // Edit form state
  const [editForm, setEditForm] = useState({
    rootDir: '',
    backendKind: 'pi-session' as 'pi-session' | 'agents-sdk-session',
    model: '',
    systemPrompt: '',
    permissionPolicy: 'ask' as PermissionPolicy,
  });

  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatRelativeTime = (timestamp: string) => {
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
    if (!project) return;
    setEditForm({
      rootDir: project.rootDir,
      backendKind: project.sessionBackend?.kind || 'pi-session',
      model: project.sessionBackend?.model || '',
      systemPrompt: project.sessionBackend?.systemPrompt || '',
      permissionPolicy: typeof project.permissionPolicy === 'string' ? project.permissionPolicy : 'ask',
    });
    setIsEditing(true);
  };

  const handleSave = async () => {
    try {
      await doUpdateProject({
        rootDir: editForm.rootDir,
        sessionBackend: {
          kind: editForm.backendKind,
          model: editForm.model || undefined,
          systemPrompt: editForm.systemPrompt || undefined,
        },
        permissionPolicy: editForm.permissionPolicy,
      });
      toast.success('Project updated');
      setIsEditing(false);
      refetch();
    } catch (err) {
      toast.error('Failed to update project', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDelete = async () => {
    try {
      await doDeleteProject();
      toast.success('Project deleted');
      navigate('/projects');
    } catch (err) {
      toast.error('Failed to delete project', err instanceof Error ? err.message : undefined);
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
        <p className="text-muted-foreground">No project ID provided</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate('/projects')}>
          Back to Projects
        </Button>
      </div>
    );
  }

  if (isLoading && !project) {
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
        title="Failed to load project"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  if (!project) {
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
              <h1 className="text-xl font-semibold font-mono">{project.projectId}</h1>
            </div>
            <p className="text-sm text-muted-foreground mt-1">{project.rootDir}</p>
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
            <span className="text-2xl font-bold font-mono">{project.stats.totalSessions}</span>
            {project.stats.activeSessions > 0 && (
              <span className="text-sm text-status-healthy">
                {project.stats.activeSessions} active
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
          <span className="text-2xl font-bold font-mono">{project.stats.totalBindings}</span>
        </button>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Terminal className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Backend</span>
          </div>
          <span className="font-mono text-sm">{project.sessionBackend?.kind || 'default'}</span>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Activity className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Last Activity</span>
          </div>
          <span className="text-sm">
            {project.stats.lastActivity ? formatRelativeTime(project.stats.lastActivity) : '—'}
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
              {project.sessions.length}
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
              {project.bindings.length}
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
          {project.sessions.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <Radio className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No sessions</h3>
              <p className="text-xs text-muted-foreground">
                Sessions will appear here when created for this project
              </p>
            </div>
          ) : (
            <DataTable
              columns={sessionColumns}
              data={project.sessions}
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

          {project.bindings.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <h3 className="text-sm font-medium mb-1">No bindings</h3>
              <p className="text-xs text-muted-foreground mb-4">
                Bind this project to gateway channels
              </p>
              <Button size="sm" onClick={() => setShowAddBindingModal(true)}>
                <Plus className="w-4 h-4 mr-2" />
                Add Binding
              </Button>
            </div>
          ) : (
            <DataTable
              columns={bindingColumns}
              data={project.bindings}
              keyExtractor={(b) => b.bindingId}
            />
          )}
        </div>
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
              onChange={(e) => setEditForm({ ...editForm, backendKind: e.target.value as 'pi-session' | 'agents-sdk-session' })}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              disabled={!isEditing}
            >
              <option value="pi-session">pi-session</option>
              <option value="agents-sdk-session">agents-sdk-session</option>
            </select>
          </div>

          {/* Model */}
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

          {/* Permission Policy */}
          <div>
            <label className="block text-sm font-medium mb-2">Permission Policy</label>
            <select
              value={editForm.permissionPolicy}
              onChange={(e) => setEditForm({ ...editForm, permissionPolicy: e.target.value as PermissionPolicy })}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              disabled={!isEditing}
            >
              <option value="ask">Ask (prompt for permissions)</option>
              <option value="allow-all">Allow All (auto-approve)</option>
              <option value="deny-all">Deny All (auto-reject)</option>
            </select>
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
                Are you sure you want to delete <span className="font-mono text-foreground">{project.projectId}</span>?
                This action cannot be undone.
              </p>
              {project.sessions.length > 0 && (
                <p className="text-sm text-status-warning mt-2">
                  This project has {project.sessions.length} session(s) that will be orphaned.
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
          projectId={project.projectId}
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

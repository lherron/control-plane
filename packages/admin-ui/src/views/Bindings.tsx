import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Search,
  Plus,
  Link2,
  Trash2,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { useToast } from '@/contexts';
import {
  listBindings,
  listProjects,
  createBinding,
  deleteBinding,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { Binding, ProjectConfig } from '@/types/api';

export function Bindings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(searchParams.get('action') === 'create');
  const [deleteTarget, setDeleteTarget] = useState<Binding | null>(null);
  const toast = useToast();

  const { data: bindings, isLoading, error, refetch } = useApiData(listBindings);
  const { data: projects } = useApiData(listProjects);

  // Handle URL action param
  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      setShowCreateModal(true);
      setSearchParams({});
    }
  }, [searchParams, setSearchParams]);

  const filteredBindings = (bindings || []).filter((binding) => {
    const searchLower = searchQuery.toLowerCase();
    return (
      binding.bindingId.toLowerCase().includes(searchLower) ||
      binding.gatewayId.toLowerCase().includes(searchLower) ||
      binding.projectId.toLowerCase().includes(searchLower) ||
      binding.conversation.channelId?.toLowerCase().includes(searchLower) ||
      binding.conversation.threadId?.toLowerCase().includes(searchLower)
    );
  });

  const formatConversation = (binding: Binding) => {
    const parts: string[] = [];
    if (binding.conversation.channelId) parts.push(`channel:${binding.conversation.channelId}`);
    if (binding.conversation.threadId) parts.push(`thread:${binding.conversation.threadId}`);
    if (binding.conversation.userId) parts.push(`user:${binding.conversation.userId}`);
    if (binding.conversation.workspaceId) parts.push(`workspace:${binding.conversation.workspaceId}`);
    return parts.join(' · ');
  };

  const formatDate = (timestamp: string | number) => {
    return new Date(timestamp).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const handleCreateSuccess = () => {
    setShowCreateModal(false);
    refetch();
    toast.success('Binding created', 'The binding has been added');
  };

  const handleDeleteSuccess = () => {
    setDeleteTarget(null);
    refetch();
    toast.success('Binding deleted', 'The binding has been removed');
  };

  const columns: Column<Binding>[] = [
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
        <div className="flex items-center gap-2">
          <span className={cn(
            'px-2 py-0.5 rounded text-xs font-medium',
            binding.conversation.kind === 'discord' && 'bg-indigo-500/10 text-indigo-400',
            binding.conversation.kind === 'terminal' && 'bg-green-500/10 text-green-400',
            binding.conversation.kind === 'web' && 'bg-blue-500/10 text-blue-400'
          )}>
            {binding.conversation.kind}
          </span>
          <span className="font-mono text-xs">{binding.gatewayId}</span>
        </div>
      ),
    },
    {
      key: 'conversation',
      header: 'Conversation',
      render: (binding) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatConversation(binding) || '—'}
        </span>
      ),
    },
    {
      key: 'projectId',
      header: 'Project',
      render: (binding) => (
        <Link
          to={`/projects/${binding.projectId}`}
          className="font-mono text-xs text-primary hover:underline"
        >
          {binding.projectId}
        </Link>
      ),
    },
    {
      key: 'sessionId',
      header: 'Session',
      render: (binding) =>
        binding.sessionId ? (
          <Link
            to={`/sessions/${binding.sessionId}`}
            className="font-mono text-xs text-primary hover:underline"
          >
            {binding.sessionId}
          </Link>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
    {
      key: 'createdAt',
      header: 'Created',
      render: (binding) => (
        <span className="text-xs text-muted-foreground">{formatDate(binding.createdAt)}</span>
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
          className="h-8 w-8 text-destructive/70 hover:text-destructive hover:bg-destructive/10"
          onClick={(e) => {
            e.stopPropagation();
            setDeleteTarget(binding);
          }}
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      ),
    },
  ];

  if (isLoading && !bindings) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="w-80 h-10 bg-muted/50 rounded-md animate-pulse" />
          <div className="w-32 h-9 bg-muted/50 rounded-md animate-pulse" />
        </div>
        <TableSkeleton rows={6} columns={7} />
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load bindings"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search bindings..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-80 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        <Button size="sm" onClick={() => setShowCreateModal(true)}>
          <Plus className="w-4 h-4 mr-2" />
          Create Binding
        </Button>
      </div>

      {/* Bindings Table */}
      {filteredBindings.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-12 text-center">
          <Link2 className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-medium mb-2">No bindings found</h3>
          <p className="text-sm text-muted-foreground mb-4">
            {searchQuery ? 'Try a different search term' : 'Create a binding to connect gateways to projects'}
          </p>
          {!searchQuery && (
            <Button onClick={() => setShowCreateModal(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Create Binding
            </Button>
          )}
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={filteredBindings}
          keyExtractor={(b) => b.bindingId}
        />
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <CreateBindingModal
          projects={projects || []}
          onClose={() => setShowCreateModal(false)}
          onSuccess={handleCreateSuccess}
        />
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <DeleteBindingModal
          binding={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onSuccess={handleDeleteSuccess}
        />
      )}
    </div>
  );
}

interface CreateBindingModalProps {
  projects: ProjectConfig[];
  onClose: () => void;
  onSuccess: () => void;
}

function CreateBindingModal({ projects, onClose, onSuccess }: CreateBindingModalProps) {
  const [gatewayId, setGatewayId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [conversationKind, setConversationKind] = useState<'discord' | 'terminal'>('discord');
  const [channelId, setChannelId] = useState('');
  const [threadId, setThreadId] = useState('');
  const toast = useToast();

  const { mutate, isLoading, error } = useApiMutation(createBinding);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gatewayId || !projectId) return;

    try {
      await mutate({
        gatewayId,
        projectId,
        conversation: {
          kind: conversationKind,
          ...(conversationKind === 'discord' && {
            channelId: channelId || undefined,
            threadId: threadId || undefined,
          }),
        },
      });
      onSuccess();
    } catch (err) {
      toast.error('Failed to create binding', err instanceof Error ? err.message : 'Unknown error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
        <form onSubmit={handleSubmit}>
          <div className="p-6 border-b border-border">
            <h2 className="text-lg font-semibold">Create Binding</h2>
            <p className="text-sm text-muted-foreground mt-1">
              Connect a gateway conversation to a project
            </p>
          </div>

          <div className="p-6 space-y-4">
            {/* Gateway ID */}
            <div>
              <label className="block text-sm font-medium mb-2">Gateway ID</label>
              <input
                type="text"
                value={gatewayId}
                onChange={(e) => setGatewayId(e.target.value)}
                placeholder="e.g., discord-main"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>

            {/* Project */}
            <div>
              <label className="block text-sm font-medium mb-2">Project</label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Select a project...</option>
                {projects.map((p) => (
                  <option key={p.projectId} value={p.projectId}>{p.projectId}</option>
                ))}
              </select>
            </div>

            {/* Conversation Kind */}
            <div>
              <label className="block text-sm font-medium mb-2">Conversation Type</label>
              <div className="flex gap-3">
                <label className={cn(
                  'flex-1 px-4 py-3 rounded-md border cursor-pointer transition-colors',
                  conversationKind === 'discord' ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground'
                )}>
                  <input
                    type="radio"
                    name="kind"
                    value="discord"
                    checked={conversationKind === 'discord'}
                    onChange={() => setConversationKind('discord')}
                    className="sr-only"
                  />
                  <span className="block text-sm font-medium">Discord</span>
                </label>
                <label className={cn(
                  'flex-1 px-4 py-3 rounded-md border cursor-pointer transition-colors',
                  conversationKind === 'terminal' ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground'
                )}>
                  <input
                    type="radio"
                    name="kind"
                    value="terminal"
                    checked={conversationKind === 'terminal'}
                    onChange={() => setConversationKind('terminal')}
                    className="sr-only"
                  />
                  <span className="block text-sm font-medium">Terminal</span>
                </label>
              </div>
            </div>

            {/* Conversation Details */}
            {conversationKind === 'discord' && (
              <>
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
                <div>
                  <label className="block text-sm font-medium mb-2">Thread ID (optional)</label>
                  <input
                    type="text"
                    value={threadId}
                    onChange={(e) => setThreadId(e.target.value)}
                    placeholder="987654321098765432"
                    className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                  />
                </div>
              </>
            )}

            {error && (
              <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive">
                {error.message}
              </div>
            )}
          </div>

          <div className="p-6 border-t border-border flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={onClose} disabled={isLoading}>
              Cancel
            </Button>
            <Button type="submit" disabled={!gatewayId || !projectId || isLoading}>
              {isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Create Binding
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteBindingModalProps {
  binding: Binding;
  onClose: () => void;
  onSuccess: () => void;
}

function DeleteBindingModal({ binding, onClose, onSuccess }: DeleteBindingModalProps) {
  const toast = useToast();
  const { mutate, isLoading, error } = useApiMutation(deleteBinding);

  const handleDelete = async () => {
    try {
      await mutate(binding.bindingId);
      onSuccess();
    } catch (err) {
      toast.error('Failed to delete binding', err instanceof Error ? err.message : 'Unknown error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6">
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 rounded-full bg-destructive/10">
              <AlertTriangle className="w-6 h-6 text-destructive" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Delete Binding</h2>
              <p className="text-sm text-muted-foreground">This action cannot be undone</p>
            </div>
          </div>

          <div className="rounded-md border border-border bg-muted/20 p-4 mb-4">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <span className="text-muted-foreground">Binding:</span>
                <span className="font-mono ml-2">{binding.bindingId}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Gateway:</span>
                <span className="font-mono ml-2">{binding.gatewayId}</span>
              </div>
              <div>
                <span className="text-muted-foreground">Project:</span>
                <span className="font-mono ml-2">{binding.projectId}</span>
              </div>
            </div>
          </div>

          <p className="text-sm text-muted-foreground">
            Deleting this binding will disconnect the gateway conversation from the project.
            Any active sessions may be affected.
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive">
              {error.message}
            </div>
          )}
        </div>

        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleDelete} disabled={isLoading}>
            {isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Delete Binding
          </Button>
        </div>
      </div>
    </div>
  );
}

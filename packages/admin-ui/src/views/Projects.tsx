import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Filter,
  FolderKanban,
  MoreVertical,
  Trash2,
  Settings,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { ProjectCardSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { useToast } from '@/contexts';
import {
  listProjects,
  listSessions,
  listBindings,
  createProject,
  deleteProject,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { ProjectConfig } from '@/types/api';

export function Projects() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(searchParams.get('action') === 'create');
  const [deleteTarget, setDeleteTarget] = useState<ProjectConfig | null>(null);
  const toast = useToast();

  // Fetch data
  const { data: projects, isLoading: projectsLoading, error: projectsError, refetch } = useApiData(listProjects);
  const { data: sessions } = useApiData(listSessions);
  const { data: bindings } = useApiData(listBindings);

  // Handle URL action param
  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      setShowCreateModal(true);
      setSearchParams({});
    }
  }, [searchParams, setSearchParams]);

  const filteredProjects = (projects || []).filter((p) =>
    p.projectId.toLowerCase().includes(searchQuery.toLowerCase()) ||
    p.rootDir.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const getProjectStats = (projectId: string) => {
    const projectSessions = (sessions || []).filter((s) => s.projectId === projectId);
    const projectBindings = (bindings || []).filter((b) => b.projectId === projectId);
    const activeSessions = projectSessions.filter((s) => s.status === 'active').length;
    const hasErrors = projectSessions.some((s) => s.status === 'error');

    return { sessions: projectSessions.length, activeSessions, bindings: projectBindings.length, hasErrors };
  };

  const handleCreateSuccess = () => {
    setShowCreateModal(false);
    refetch();
    toast.success('Project created', 'The project has been added to the control plane');
  };

  const handleDeleteSuccess = () => {
    setDeleteTarget(null);
    refetch();
    toast.success('Project deleted', 'The project has been removed from the control plane');
  };

  if (projectsLoading && !projects) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="w-64 h-10 bg-muted/50 rounded-md animate-pulse" />
          <div className="w-28 h-9 bg-muted/50 rounded-md animate-pulse" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <ProjectCardSkeleton key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (projectsError) {
    return (
      <InlineError
        title="Failed to load projects"
        message={projectsError.message}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search projects..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-64 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
            />
          </div>

          {/* Filter */}
          <Button variant="outline" size="sm">
            <Filter className="w-4 h-4 mr-2" />
            Filter
          </Button>
        </div>

        <Button size="sm" onClick={() => setShowCreateModal(true)}>
          <Plus className="w-4 h-4 mr-2" />
          Add Project
        </Button>
      </div>

      {/* Projects Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredProjects.map((project) => (
          <ProjectCard
            key={project.projectId}
            project={project}
            stats={getProjectStats(project.projectId)}
            onDelete={() => setDeleteTarget(project)}
          />
        ))}

        {filteredProjects.length === 0 && (
          <div className="col-span-full rounded-lg border border-border bg-card p-12 text-center">
            <FolderKanban className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <h3 className="text-lg font-medium mb-2">No projects found</h3>
            <p className="text-sm text-muted-foreground mb-4">
              {searchQuery ? 'Try a different search term' : 'Get started by creating your first project'}
            </p>
            {!searchQuery && (
              <Button onClick={() => setShowCreateModal(true)}>
                <Plus className="w-4 h-4 mr-2" />
                Create Project
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <CreateProjectModal
          onClose={() => setShowCreateModal(false)}
          onSuccess={handleCreateSuccess}
        />
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <DeleteProjectModal
          project={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onSuccess={handleDeleteSuccess}
        />
      )}
    </div>
  );
}

interface ProjectCardProps {
  project: ProjectConfig;
  stats: { sessions: number; activeSessions: number; bindings: number; hasErrors: boolean };
  onDelete: () => void;
}

function ProjectCard({ project, stats, onDelete }: ProjectCardProps) {
  const [showMenu, setShowMenu] = useState(false);
  const status = stats.hasErrors ? 'error' : stats.activeSessions > 0 ? 'active' : 'idle';

  return (
    <Link
      to={`/projects/${project.projectId}`}
      className="group relative rounded-lg border border-border bg-card overflow-hidden hover:border-primary/30 hover:bg-accent/30 transition-all block cursor-pointer"
    >
      {/* Header */}
      <div className="p-4 border-b border-border">
        <div className="flex items-start justify-between">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold group-hover:text-primary transition-colors truncate">
                {project.projectId}
              </span>
              <StatusBadge status={status} showDot />
            </div>
            <p className="text-xs text-muted-foreground truncate">{project.rootDir}</p>
          </div>

          <div className="relative" onClick={(e) => e.preventDefault()}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 opacity-0 group-hover:opacity-100 transition-opacity"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setShowMenu(!showMenu);
              }}
            >
              <MoreVertical className="w-4 h-4" />
            </Button>

            {showMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowMenu(false); }} />
                <div className="absolute right-0 top-full mt-1 w-40 rounded-md border border-border bg-popover shadow-lg z-20">
                  <div className="py-1">
                    <button
                      className="w-full px-3 py-2 text-sm text-left hover:bg-muted flex items-center gap-2"
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    >
                      <Settings className="w-4 h-4" />
                      Edit Config
                    </button>
                    <button
                      className="w-full px-3 py-2 text-sm text-left hover:bg-muted flex items-center gap-2"
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Directory
                    </button>
                    <button
                      className="w-full px-3 py-2 text-sm text-left hover:bg-muted text-destructive flex items-center gap-2"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowMenu(false);
                        onDelete();
                      }}
                    >
                      <Trash2 className="w-4 h-4" />
                      Delete
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="p-4 grid grid-cols-3 gap-4 text-center">
        <div>
          <p className="data-label mb-1">Sessions</p>
          <p className="text-lg font-semibold font-mono">{stats.sessions}</p>
        </div>
        <div>
          <p className="data-label mb-1">Active</p>
          <p className={cn('text-lg font-semibold font-mono', stats.activeSessions > 0 && 'text-status-active')}>
            {stats.activeSessions}
          </p>
        </div>
        <div>
          <p className="data-label mb-1">Bindings</p>
          <p className="text-lg font-semibold font-mono">{stats.bindings}</p>
        </div>
      </div>

      {/* Footer */}
      <div className="px-4 py-3 bg-muted/20 border-t border-border flex items-center justify-between text-xs">
        <div className="flex items-center gap-3">
          <span className="text-muted-foreground">Backend:</span>
          <span className="font-mono">{project.sessionBackend?.kind || 'default'}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-muted-foreground">Policy:</span>
          <span className={cn(
            'font-mono',
            project.permissionPolicy === 'allow-all' && 'text-status-healthy',
            project.permissionPolicy === 'deny-all' && 'text-status-error',
            (project.permissionPolicy === 'ask' || !project.permissionPolicy) && 'text-status-warning'
          )}>
            {typeof project.permissionPolicy === 'string'
              ? project.permissionPolicy
              : project.permissionPolicy
                ? 'custom'
                : 'ask'}
          </span>
        </div>
      </div>
    </Link>
  );
}

interface CreateProjectModalProps {
  onClose: () => void;
  onSuccess: () => void;
}

function CreateProjectModal({ onClose, onSuccess }: CreateProjectModalProps) {
  const [rootDir, setRootDir] = useState('');
  const [projectId, setProjectId] = useState('');
  const [backend, setBackend] = useState<'pi-session' | 'agents-sdk-session'>('pi-session');
  const [policy, setPolicy] = useState<'allow-all' | 'deny-all' | 'ask'>('ask');
  const toast = useToast();

  const { mutate, isLoading, error } = useApiMutation(createProject);

  const derivedProjectId = rootDir.split('/').filter(Boolean).pop() || '';
  const effectiveProjectId = projectId || derivedProjectId;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rootDir || !effectiveProjectId) return;

    try {
      await mutate({
        projectId: effectiveProjectId,
        rootDir,
        sessionBackend: { kind: backend },
        permissionPolicy: policy,
      });
      onSuccess();
    } catch (err) {
      toast.error('Failed to create project', err instanceof Error ? err.message : 'Unknown error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
        <form onSubmit={handleSubmit}>
          <div className="p-6 border-b border-border">
            <h2 className="text-lg font-semibold">Create Project</h2>
            <p className="text-sm text-muted-foreground mt-1">Add a new project to the control plane</p>
          </div>

          <div className="p-6 space-y-4">
            {/* Root Directory */}
            <div>
              <label className="block text-sm font-medium mb-2">Root Directory</label>
              <input
                type="text"
                value={rootDir}
                onChange={(e) => setRootDir(e.target.value)}
                placeholder="/path/to/project"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>

            {/* Project ID */}
            <div>
              <label className="block text-sm font-medium mb-2">Project ID</label>
              <input
                type="text"
                value={projectId || derivedProjectId}
                onChange={(e) => setProjectId(e.target.value)}
                placeholder="my-project"
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
              <p className="text-xs text-muted-foreground mt-1">Auto-derived from directory name if left empty</p>
            </div>

            {/* Session Backend */}
            <div>
              <label className="block text-sm font-medium mb-2">Session Backend</label>
              <div className="flex gap-3">
                <label className={cn(
                  'flex-1 px-4 py-3 rounded-md border cursor-pointer transition-colors',
                  backend === 'pi-session' ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground'
                )}>
                  <input
                    type="radio"
                    name="backend"
                    value="pi-session"
                    checked={backend === 'pi-session'}
                    onChange={() => setBackend('pi-session')}
                    className="sr-only"
                  />
                  <span className="block font-mono text-sm">pi-session</span>
                  <span className="block text-xs text-muted-foreground mt-1">Prompt interface sessions</span>
                </label>
                <label className={cn(
                  'flex-1 px-4 py-3 rounded-md border cursor-pointer transition-colors',
                  backend === 'agents-sdk-session' ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground'
                )}>
                  <input
                    type="radio"
                    name="backend"
                    value="agents-sdk-session"
                    checked={backend === 'agents-sdk-session'}
                    onChange={() => setBackend('agents-sdk-session')}
                    className="sr-only"
                  />
                  <span className="block font-mono text-sm">agents-sdk</span>
                  <span className="block text-xs text-muted-foreground mt-1">Agents SDK sessions</span>
                </label>
              </div>
            </div>

            {/* Permission Policy */}
            <div>
              <label className="block text-sm font-medium mb-2">Permission Policy</label>
              <select
                value={policy}
                onChange={(e) => setPolicy(e.target.value as typeof policy)}
                className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="ask">Ask - Prompt for permissions</option>
                <option value="allow-all">Allow All - Auto-approve</option>
                <option value="deny-all">Deny All - Block by default</option>
              </select>
            </div>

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
            <Button type="submit" disabled={!rootDir || !effectiveProjectId || isLoading}>
              {isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Create Project
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteProjectModalProps {
  project: ProjectConfig;
  onClose: () => void;
  onSuccess: () => void;
}

function DeleteProjectModal({ project, onClose, onSuccess }: DeleteProjectModalProps) {
  const toast = useToast();
  const { mutate, isLoading, error } = useApiMutation(deleteProject);

  const handleDelete = async () => {
    try {
      await mutate(project.projectId);
      onSuccess();
    } catch (err) {
      toast.error('Failed to delete project', err instanceof Error ? err.message : 'Unknown error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6">
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 rounded-full bg-destructive/10">
              <Trash2 className="w-6 h-6 text-destructive" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Delete Project</h2>
              <p className="text-sm text-muted-foreground">This action cannot be undone</p>
            </div>
          </div>

          <div className="rounded-md border border-border bg-muted/20 p-4 mb-4">
            <p className="font-mono text-sm">{project.projectId}</p>
            <p className="text-xs text-muted-foreground mt-1">{project.rootDir}</p>
          </div>

          <p className="text-sm text-muted-foreground">
            Deleting this project will remove its configuration. Sessions and bindings
            associated with this project may be affected.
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
            Delete Project
          </Button>
        </div>
      </div>
    </div>
  );
}

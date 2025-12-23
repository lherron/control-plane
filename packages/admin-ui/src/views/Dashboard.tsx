import { Link } from 'react-router-dom';
import {
  FolderKanban,
  Radio,
  Zap,
  Router,
  Link2,
  Plus,
  ArrowRight,
  Activity,
  Clock,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MetricTile } from '@/components/ui/metric-tile';
import { StatusBadge } from '@/components/ui/status-badge';
import { DashboardSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { getDashboardData, type DashboardData } from '@/lib/api-client';
import type { SessionRecord, ProjectConfig, Run } from '@/types/api';

// Polling interval for dashboard data (10 seconds)
const POLLING_INTERVAL = 10000;

export function Dashboard() {
  const { data, isLoading, error, refetch } = useApiData<DashboardData>(
    getDashboardData,
    { pollingInterval: POLLING_INTERVAL }
  );

  if (isLoading && !data) {
    return <DashboardSkeleton />;
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load dashboard"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  if (!data) {
    return null;
  }

  const { projects, sessions, recentRuns, metrics } = data;

  return (
    <div className="space-y-6">
      {/* Metrics Grid with Quick Actions */}
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="outline" asChild>
          <Link to="/projects?action=create">
            <Plus className="w-4 h-4 mr-2" />
            Add Project
          </Link>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link to="/bindings?action=create">
            <Link2 className="w-4 h-4 mr-2" />
            Add Binding
          </Link>
        </Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <MetricTile
          label="Projects"
          value={metrics.totalProjects}
          icon={FolderKanban}
          href="/projects"
          status="neutral"
        />
        <MetricTile
          label="Active Sessions"
          value={metrics.activeSessions}
          icon={Radio}
          href="/sessions?status=active"
          status={metrics.activeSessions > 0 ? 'healthy' : 'neutral'}
        />
        <MetricTile
          label="Running"
          value={metrics.runningRuns}
          icon={Zap}
          href="/runs?status=running"
          status={metrics.runningRuns > 0 ? 'healthy' : 'neutral'}
        />
        <MetricTile
          label="Queued"
          value={metrics.queuedRuns}
          icon={Activity}
          href="/runs?status=queued"
          status={metrics.queuedRuns > 0 ? 'warning' : 'neutral'}
        />
        <MetricTile
          label="Gateways Online"
          value={metrics.onlineGateways}
          icon={Router}
          href="/gateways"
          status={metrics.onlineGateways > 0 ? 'healthy' : 'error'}
        />
        <MetricTile
          label="Bindings"
          value={metrics.totalBindings}
          icon={Link2}
          href="/bindings"
          status="neutral"
        />
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Project Health Grid */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Project Health</h3>
            <Link to="/projects" className="text-xs text-primary hover:underline flex items-center gap-1">
              View All <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          {projects.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-8 text-center">
              <FolderKanban className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground mb-4">No projects configured</p>
              <Button size="sm" asChild>
                <Link to="/projects?action=create">
                  <Plus className="w-4 h-4 mr-2" />
                  Create Project
                </Link>
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {projects.map((project) => (
                <ProjectHealthCard
                  key={project.projectId}
                  project={project}
                  sessions={sessions.filter((s) => s.projectId === project.projectId)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Recent Runs */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Recent Runs</h3>
            <Link to="/runs" className="text-xs text-primary hover:underline flex items-center gap-1">
              View All <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          {recentRuns.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-4 text-center">
              <Zap className="w-6 h-6 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No runs yet</p>
            </div>
          ) : (
            <div className="space-y-2">
              {recentRuns.slice(0, 8).map((run) => (
                <RunCard key={run.runId} run={run} />
              ))}
              {recentRuns.length > 8 && (
                <Link
                  to="/runs"
                  className="block text-center text-xs text-primary hover:underline py-2"
                >
                  +{recentRuns.length - 8} more runs
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ProjectHealthCard({
  project,
  sessions,
}: {
  project: ProjectConfig;
  sessions: SessionRecord[];
}) {
  const hasActiveSessions = sessions.some((s) => s.status === 'active');
  const hasErrors = sessions.some((s) => s.status === 'error');
  const status = hasErrors ? 'error' : hasActiveSessions ? 'active' : 'idle';

  return (
    <Link
      to={`/projects/${project.projectId}`}
      className="rounded-lg border border-border bg-card p-3 hover:border-primary/30 transition-colors group"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="font-mono text-sm font-medium group-hover:text-primary transition-colors">
          {project.projectId}
        </span>
        <StatusBadge status={status} showDot />
      </div>
      <p className="text-xs text-muted-foreground truncate">{project.rootDir}</p>
      <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
        <span>{sessions.length} sessions</span>
        <span>{project.sessionBackend?.kind || 'default'}</span>
      </div>
    </Link>
  );
}

function RunCard({ run }: { run: Run }) {
  const formatRelativeTime = (timestamp: string | number) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);

    if (diffMins < 1) return 'just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return date.toLocaleDateString();
  };

  return (
    <Link
      to={`/runs/${run.runId}`}
      className="block rounded-lg border border-border bg-card p-3 hover:border-primary/30 transition-colors"
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-sm line-clamp-1">
          {run.inputPreview || run.ui?.title || 'Untitled run'}
        </span>
        <StatusBadge status={run.status} pulse={run.status === 'running'} />
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-mono text-primary">{run.projectId}</span>
        <span>·</span>
        <span className="flex items-center gap-1">
          <Clock className="w-3 h-3" />
          {formatRelativeTime(run.createdAt)}
        </span>
      </div>
    </Link>
  );
}

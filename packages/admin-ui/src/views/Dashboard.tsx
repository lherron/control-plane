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
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MetricTile } from '@/components/ui/metric-tile';
import { StatusBadge } from '@/components/ui/status-badge';
import { DashboardSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import { getDashboardData, type DashboardData } from '@/lib/api-client';
import type { SessionRecord, ProjectConfig } from '@/types/api';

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

  const { projects, sessions, bindings, metrics } = data;
  const activeSessions = sessions.filter((s) => s.status === 'active');

  return (
    <div className="space-y-6">
      {/* Quick Actions */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-medium text-muted-foreground">Quick Actions</h2>
        </div>
        <div className="flex items-center gap-2">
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
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <MetricTile
          label="Projects"
          value={metrics.totalProjects}
          icon={FolderKanban}
          status="neutral"
        />
        <MetricTile
          label="Active Sessions"
          value={metrics.activeSessions}
          icon={Radio}
          status={metrics.activeSessions > 0 ? 'healthy' : 'neutral'}
        />
        <MetricTile
          label="Running"
          value={metrics.runningRuns}
          icon={Zap}
          status={metrics.runningRuns > 0 ? 'healthy' : 'neutral'}
        />
        <MetricTile
          label="Queued"
          value={metrics.queuedRuns}
          icon={Activity}
          status={metrics.queuedRuns > 0 ? 'warning' : 'neutral'}
        />
        <MetricTile
          label="Gateways Online"
          value={metrics.onlineGateways}
          icon={Router}
          status={metrics.onlineGateways > 0 ? 'healthy' : 'error'}
        />
        <MetricTile
          label="Bindings"
          value={metrics.totalBindings}
          icon={Link2}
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

        {/* Active Sessions */}
        <div className="space-y-4">
          <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Active Sessions</h3>

          {activeSessions.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-4 text-center">
              <Radio className="w-6 h-6 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">No active sessions</p>
            </div>
          ) : (
            <div className="space-y-2">
              {activeSessions.slice(0, 5).map((session) => (
                <SessionCard key={session.sessionId} session={session} />
              ))}
              {activeSessions.length > 5 && (
                <Link
                  to="/sessions?status=active"
                  className="block text-center text-xs text-primary hover:underline py-2"
                >
                  +{activeSessions.length - 5} more active sessions
                </Link>
              )}
            </div>
          )}

          {/* Recent Bindings */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">Recent Bindings</h3>
              <Link to="/bindings" className="text-xs text-primary hover:underline flex items-center gap-1">
                View All <ArrowRight className="w-3 h-3" />
              </Link>
            </div>

            {bindings.length === 0 ? (
              <div className="rounded-lg border border-border bg-card p-4 text-center">
                <Link2 className="w-6 h-6 text-muted-foreground mx-auto mb-2" />
                <p className="text-sm text-muted-foreground">No bindings configured</p>
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-card divide-y divide-border">
                {bindings.slice(0, 4).map((binding) => (
                  <div key={binding.bindingId} className="p-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-primary">{binding.projectId}</span>
                      <span className="text-xs text-muted-foreground">{binding.gatewayId}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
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

function SessionCard({ session }: { session: SessionRecord }) {
  return (
    <Link
      to={`/sessions/${session.sessionId}`}
      className="block rounded-lg border border-border bg-card p-3 hover:border-primary/30 transition-colors"
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-sm font-medium">{session.name || session.sessionId}</span>
        <StatusBadge status={session.status} pulse />
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-mono text-primary">{session.projectId}</span>
        {session.gatewayMeta && (
          <>
            <span>·</span>
            <span>{session.gatewayMeta.gatewayKind}</span>
          </>
        )}
      </div>
    </Link>
  );
}

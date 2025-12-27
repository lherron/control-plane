import { useState, useEffect } from 'react';
import { Shield, RefreshCw, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { listProjects, getGuardrails, updateGuardrails, ApiError } from '@/lib/api-client';
import type { GuardrailsConfig, ProjectConfig } from '@/types/api';
import { cn } from '@/lib/utils';

export function Guardrails() {
  const { data: projects } = useApiData<ProjectConfig[]>(listProjects);
  const [selectedProject, setSelectedProject] = useState<string>('');

  const { data: guardrails, error, refetch, isRefetching } = useApiData<GuardrailsConfig>(
    () => getGuardrails(selectedProject),
    { immediate: !!selectedProject }
  );

  const { mutate: doUpdate, isPending } = useApiMutation(
    (payload: { projectId: string; guardrails: GuardrailsConfig }) =>
      updateGuardrails(payload.projectId, payload.guardrails)
  );

  const showUnavailable = error instanceof ApiError && error.isNotFound;

  const [form, setForm] = useState<GuardrailsConfig>({});

  useEffect(() => {
    if (!guardrails) return;
    setForm({
      maxTokens: guardrails.maxTokens,
      maxToolCalls: guardrails.maxToolCalls,
      maxCostUsd: guardrails.maxCostUsd,
      maxRunDurationMs: guardrails.maxRunDurationMs,
      blockedOutputPatterns: guardrails.blockedOutputPatterns ?? [],
    });
  }, [guardrails]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Shield className="w-4 h-4 text-primary" />
          <span className="text-xs uppercase tracking-wider">Guardrails</span>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching || !selectedProject}>
          <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      <div className="rounded-lg border border-border bg-card p-4 space-y-4">
        <div>
          <label className="block text-sm font-medium mb-2">Project</label>
          <select
            value={selectedProject}
            onChange={(e) => {
              setSelectedProject(e.target.value);
            }}
            className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">Select a project</option>
            {(projects || []).map((project) => (
              <option key={project.projectId} value={project.projectId}>
                {project.projectId}
              </option>
            ))}
          </select>
        </div>

        {showUnavailable && (
          <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-sm text-status-warning">
            Guardrail endpoints are not available yet.
          </div>
        )}

        {!showUnavailable && error && (
          <InlineError title="Failed to load guardrails" message={error.message} onRetry={refetch} />
        )}

        {!showUnavailable && selectedProject && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-2">Max Tokens</label>
                <input
                  type="number"
                  value={form.maxTokens ?? ''}
                  onChange={(e) => setForm({ ...form, maxTokens: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-2">Max Tool Calls</label>
                <input
                  type="number"
                  value={form.maxToolCalls ?? ''}
                  onChange={(e) => setForm({ ...form, maxToolCalls: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-2">Max Cost (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.maxCostUsd ?? ''}
                  onChange={(e) => setForm({ ...form, maxCostUsd: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-2">Max Run Duration (ms)</label>
                <input
                  type="number"
                  value={form.maxRunDurationMs ?? ''}
                  onChange={(e) => setForm({ ...form, maxRunDurationMs: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">Blocked Output Patterns</label>
              <textarea
                value={(form.blockedOutputPatterns || []).join('\n')}
                onChange={(e) =>
                  setForm({
                    ...form,
                    blockedOutputPatterns: e.target.value.split(/\n/).map((line) => line.trim()).filter(Boolean),
                  })
                }
                rows={4}
                className="w-full px-3 py-2 text-xs bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
              />
            </div>

            <div className="flex justify-end">
              <Button
                onClick={async () => {
                  await doUpdate({ projectId: selectedProject, guardrails: form });
                  refetch();
                }}
                disabled={isPending || !selectedProject}
              >
                {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                Save Guardrails
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  AlertTriangle,
  Clock,
  Copy,
  RefreshCw,
  Terminal,
  Wrench,
  MessageSquare,
  Loader2,
  Zap,
  FileText,
  Wand2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { useToast } from '@/contexts/ToastContext';
import { getRunDetail, previewSessionPrompt } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { RunDetail as RunDetailType, ToolCall, PromptContext } from '@/types/api';
import { ApiError } from '@/lib/api-client';

const ACTIVE_STATUSES = new Set(['queued', 'injecting', 'running', 'awaiting_permission']);

const formatTime = (timestamp: string | number) => {
  const date = new Date(timestamp);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
};

const formatDuration = (start: string | number, end?: string | number) => {
  const startDate = new Date(start);
  const endDate = end ? new Date(end) : new Date();
  const durationMs = endDate.getTime() - startDate.getTime();
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
};

export function RunDetail() {
  const { runId } = useParams<{ runId: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const [pollingInterval, setPollingInterval] = useState(0);

  const { data: run, isLoading, error, refetch, isRefetching } = useApiData<RunDetailType>(
    () => getRunDetail(runId!),
    { pollingInterval, immediate: !!runId }
  );

  useEffect(() => {
    if (!run) return;
    setPollingInterval(ACTIVE_STATUSES.has(run.status) ? 4000 : 0);
  }, [run]);

  const handleCopy = async (label: string, content: string | undefined) => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      toast.success(`${label} copied`);
    } catch (err) {
      toast.error('Failed to copy', err instanceof Error ? err.message : undefined);
    }
  };

  const handlePreviewRequest = async () => {
    if (!run?.sessionId) return;
    try {
      setPreviewError(null);
      const result = await doPreview({ userPrompt: run.input.content });
      if (result) setRequestPreview(result);
    } catch (err) {
      if (err instanceof ApiError && err.isNotFound) {
        setPreviewError('Prompt preview not available for this backend.');
      } else {
        setPreviewError(err instanceof Error ? err.message : 'Failed to preview request');
      }
    }
  };

  const toolHistory = useMemo(() => run?.toolHistory ?? [], [run]);
  const [requestPreview, setRequestPreview] = useState<PromptContext | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const { mutate: doPreview, isPending: isPreviewing } = useApiMutation(
    (payload: { userPrompt?: string }) => previewSessionPrompt(run?.sessionId ?? '', payload)
  );

  if (!runId) {
    return (
      <div className="text-center py-12">
        <p className="text-muted-foreground">No run ID provided</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate('/runs')}>
          Back to Runs
        </Button>
      </div>
    );
  }

  if (isLoading && !run) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <div className="w-8 h-8 bg-muted/50 rounded animate-pulse" />
          <div className="space-y-2">
            <div className="w-48 h-5 bg-muted/50 rounded animate-pulse" />
            <div className="w-32 h-4 bg-muted/50 rounded animate-pulse" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="rounded-lg border border-border bg-card p-4">
              <div className="h-4 w-24 bg-muted/50 rounded mb-3 animate-pulse" />
              <div className="h-24 bg-muted/30 rounded animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <InlineError
        title="Failed to load run"
        message={error.message}
        onRetry={refetch}
      />
    );
  }

  if (!run) {
    return null;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" asChild>
            <Link to="/runs">
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-semibold">Run {run.runId}</h1>
              <StatusBadge status={run.status} pulse={ACTIVE_STATUSES.has(run.status)} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              Started {formatTime(run.createdAt)}
              {run.completedAt && (
                <span className="ml-2">· Duration {formatDuration(run.createdAt, run.completedAt)}</span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {run.progress?.lastMessage && (
            <div className="hidden md:flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 px-3 py-2 rounded">
              <Loader2 className={cn('w-3 h-3', ACTIVE_STATUSES.has(run.status) && 'animate-spin')} />
              <span>{run.progress.lastMessage}</span>
            </div>
          )}
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Metadata */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between text-muted-foreground mb-2">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4" />
              <span className="text-xs uppercase tracking-wider">Run ID</span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => handleCopy('Run ID', run.runId)}
              title="Copy Run ID"
            >
              <Copy className="w-3 h-3" />
            </Button>
          </div>
          <span className="font-mono text-xs break-all">{run.runId}</span>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Terminal className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Project</span>
          </div>
          <Link
            to={`/projects/${run.projectId}`}
            className="font-mono text-sm text-primary hover:underline"
          >
            {run.projectId}
          </Link>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Clock className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Session</span>
          </div>
          {run.sessionId ? (
            <Link
              to={`/sessions/${run.sessionId}`}
              className="font-mono text-sm text-primary hover:underline"
            >
              {run.sessionId}
            </Link>
          ) : (
            <span className="text-sm text-muted-foreground">—</span>
          )}
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-2">
            <Clock className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Completed</span>
          </div>
          <span className="text-sm text-muted-foreground">
            {run.completedAt ? formatTime(run.completedAt) : '—'}
          </span>
        </div>
      </div>

      {/* Request */}
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-4 mb-3">
          <div className="flex items-center gap-2 text-muted-foreground">
            <MessageSquare className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">User Request</span>
          </div>
          <div className="flex items-center gap-2">
            {run.input.truncated && (
              <span className="text-[10px] uppercase tracking-wider text-status-warning">Truncated</span>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleCopy('Request', run.input.content)}
              title="Copy request"
            >
              <Copy className="w-4 h-4" />
            </Button>
          </div>
        </div>
        <pre className="text-sm text-foreground whitespace-pre-wrap bg-muted/30 rounded p-3 max-h-72 overflow-auto">
          {run.input.content || '—'}
        </pre>
        {run.input.attachments && run.input.attachments.length > 0 && (
          <div className="mt-3 text-xs text-muted-foreground">
            <span className="uppercase tracking-wider">Attachments</span>
            <ul className="mt-2 space-y-1">
              {run.input.attachments.map((attachment, idx) => (
                <li key={`${attachment.kind}-${idx}`} className="font-mono">
                  {attachment.kind}
                  {attachment.filename ? ` · ${attachment.filename}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Request Inspector */}
      {run.sessionId && (
        <div className="rounded-lg border border-border bg-card p-4 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-muted-foreground">
              <FileText className="w-4 h-4" />
              <span className="text-xs uppercase tracking-wider">Request Inspector</span>
            </div>
            <Button size="sm" onClick={handlePreviewRequest} disabled={isPreviewing}>
              {isPreviewing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              Preview
            </Button>
          </div>

          {previewError && (
            <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-3 text-xs text-status-warning">
              {previewError}
            </div>
          )}

          {requestPreview && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-muted-foreground uppercase tracking-wider">Tokens</div>
                  <div className="font-mono text-sm">{requestPreview.tokenEstimate}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-muted-foreground uppercase tracking-wider">Model</div>
                  <div className="font-mono text-sm">{requestPreview.model.id}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-muted-foreground uppercase tracking-wider">Provider</div>
                  <div className="font-mono text-sm">{requestPreview.model.provider}</div>
                </div>
                <div className="rounded-md border border-border bg-muted/30 p-3">
                  <div className="text-muted-foreground uppercase tracking-wider">Thinking</div>
                  <div className="font-mono text-sm">{requestPreview.model.thinkingLevel}</div>
                </div>
              </div>

              <details className="rounded-md border border-border bg-muted/20 p-3">
                <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
                  Request Messages
                </summary>
                <div className="mt-3 space-y-3">
                  {requestPreview.requestMessages.map((message, idx) => (
                    <div key={`${message.role}-${idx}`} className="rounded-md border border-border bg-background/50 p-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{message.role}</div>
                      <pre className="mt-2 text-xs whitespace-pre-wrap">{message.content}</pre>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )}
        </div>
      )}

      {/* Error */}
      {run.error && (
        <div className="rounded-lg border border-status-error/30 bg-status-error/5 p-4">
          <div className="flex items-center gap-2 text-status-error mb-3">
            <AlertTriangle className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Error</span>
            <span className="text-xs font-mono">({run.error.code})</span>
          </div>
          <p className="text-sm text-foreground">{run.error.message}</p>
        </div>
      )}

      {/* Tool Calls - only show if there are tool calls */}
      {toolHistory.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground mb-4">
            <Wrench className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Tool Calls</span>
            <span className="text-xs text-muted-foreground">({toolHistory.length})</span>
          </div>
          <div className="space-y-3">
            {toolHistory.map((tool, idx) => (
              <ToolCallRow key={`${tool.toolUseId ?? tool.toolName}-${idx}`} tool={tool} />
            ))}
          </div>
        </div>
      )}

      {/* Response */}
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-4 mb-3">
          <div className="flex items-center gap-2 text-muted-foreground">
            <MessageSquare className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Agent Response</span>
          </div>
          <div className="flex items-center gap-2">
            {run.response?.truncated && (
              <span className="text-[10px] uppercase tracking-wider text-status-warning">Truncated</span>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleCopy('Response', run.response?.content)}
              title="Copy response"
              disabled={!run.response?.content}
            >
              <Copy className="w-4 h-4" />
            </Button>
          </div>
        </div>
        <pre className="text-sm text-foreground whitespace-pre-wrap bg-muted/30 rounded p-3 max-h-96 overflow-auto">
          {run.response?.content || '—'}
        </pre>
      </div>
    </div>
  );
}

function ToolCallRow({ tool }: { tool: ToolCall }) {
  const statusLabel = tool.status ?? 'completed';
  const hasTruncation = tool.truncated?.input || tool.truncated?.output;

  return (
    <details className="rounded-lg border border-border bg-muted/20">
      <summary className="cursor-pointer list-none px-4 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs text-primary">{tool.toolName}</span>
          {tool.summary && (
            <span className="text-xs text-muted-foreground">{tool.summary}</span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="uppercase tracking-wider">{statusLabel}</span>
          {hasTruncation && (
            <span className="text-[10px] uppercase tracking-wider text-status-warning">Truncated</span>
          )}
        </div>
      </summary>
      <div className="border-t border-border px-4 py-4 space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Input</div>
            <pre className="text-xs text-foreground whitespace-pre-wrap bg-background/60 rounded p-3 max-h-56 overflow-auto">
              {tool.input || '—'}
            </pre>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Output</div>
            <pre className="text-xs text-foreground whitespace-pre-wrap bg-background/60 rounded p-3 max-h-56 overflow-auto">
              {tool.output || '—'}
            </pre>
          </div>
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          {tool.startedAt && <span>Started {formatTime(tool.startedAt)}</span>}
          {tool.completedAt && <span>Completed {formatTime(tool.completedAt)}</span>}
          {tool.approvalSource && (
            <span>Approval: {tool.approved ? 'allowed' : 'denied'} ({tool.approvalSource})</span>
          )}
        </div>
      </div>
    </details>
  );
}

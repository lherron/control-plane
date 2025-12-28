import { useState } from 'react';
import {
  Router,
  Send,
  Clock,
  CheckCircle,
  XCircle,
  MessageSquare,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { TableSkeleton } from '@/components/ui/skeleton';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData, useApiMutation } from '@/hooks';
import { listBindings, listGateways, sendMessage } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { useToast } from '@/contexts/ToastContext';
import type { Gateway, Binding } from '@/types/api';

export function Gateways() {
  const [showTestModal, setShowTestModal] = useState(false);
  const [selectedGateway, setSelectedGateway] = useState<Gateway | null>(null);

  // Fetch gateways from the API
  const { data: gateways, isLoading: gatewaysLoading, error: gatewaysError, refetch: refetchGateways } = useApiData(listGateways);

  // Fetch bindings to show gateway-binding relationships
  const { data: bindings, isLoading: bindingsLoading, error: bindingsError, refetch: refetchBindings } = useApiData(listBindings);

  const refetch = () => {
    refetchGateways();
    refetchBindings();
  };

  const formatLastSeen = (timestamp: string) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return 'just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    return date.toLocaleDateString();
  };

  const getGatewayBindings = (gatewayId: string): Binding[] => {
    if (!bindings) return [];
    return bindings.filter((b) => b.gatewayId === gatewayId);
  };

  const gatewayList = gateways || [];
  const onlineCount = gatewayList.filter((g) => g.status === 'online').length;
  const offlineCount = gatewayList.filter((g) => g.status === 'offline').length;

  if ((gatewaysLoading || bindingsLoading) && !gateways && !bindings) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-3 gap-4 max-w-md">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-20 bg-muted/50 rounded-lg animate-pulse" />
          ))}
        </div>
        <TableSkeleton rows={4} columns={4} />
      </div>
    );
  }

  if (gatewaysError || bindingsError) {
    return (
      <InlineError
        title="Failed to load gateway data"
        message={gatewaysError?.message || bindingsError?.message || 'Unknown error'}
        onRetry={refetch}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Summary Stats */}
      <div className="grid grid-cols-3 gap-4 max-w-md">
        <div className="rounded-lg border border-border bg-card p-4 text-center">
          <p className="data-label mb-1">Total</p>
          <p className="text-2xl font-bold font-mono">{gatewayList.length}</p>
        </div>
        <div className="rounded-lg border border-status-healthy/30 bg-status-healthy/5 p-4 text-center">
          <p className="data-label mb-1">Online</p>
          <p className="text-2xl font-bold font-mono text-status-healthy">{onlineCount}</p>
        </div>
        <div className="rounded-lg border border-status-idle/30 bg-status-idle/5 p-4 text-center">
          <p className="data-label mb-1">Offline</p>
          <p className="text-2xl font-bold font-mono text-status-idle">{offlineCount}</p>
        </div>
      </div>

      {/* Gateway Cards */}
      {gatewayList.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-8 text-center">
          <Router className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">No gateways connected</p>
          <p className="text-xs text-muted-foreground mt-1">
            Start a gateway to see it appear here
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {gatewayList.map((gateway) => {
          const bindings = getGatewayBindings(gateway.gatewayId);

          return (
            <div
              key={gateway.gatewayId}
              className={cn(
                'rounded-lg border bg-card overflow-hidden transition-all hover:border-primary/30 hover:bg-accent/30',
                gateway.status === 'online' && 'border-status-healthy/30',
                gateway.status === 'offline' && 'border-status-idle/30',
                gateway.status === 'degraded' && 'border-status-warning/30'
              )}
            >
              {/* Header */}
              <div className="p-4 border-b border-border">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className={cn(
                      'p-2 rounded-md',
                      gateway.status === 'online' && 'bg-status-healthy/10',
                      gateway.status === 'offline' && 'bg-muted',
                      gateway.status === 'degraded' && 'bg-status-warning/10'
                    )}>
                      <Router className={cn(
                        'w-5 h-5',
                        gateway.status === 'online' && 'text-status-healthy',
                        gateway.status === 'offline' && 'text-muted-foreground',
                        gateway.status === 'degraded' && 'text-status-warning'
                      )} />
                    </div>
                    <div>
                      <h3 className="font-mono text-sm font-semibold">{gateway.gatewayId}</h3>
                      <div className="flex items-center gap-2 mt-1">
                        <span className={cn(
                          'px-2 py-0.5 rounded text-xs font-medium',
                          gateway.kind === 'discord' && 'bg-indigo-500/10 text-indigo-400',
                          gateway.kind === 'terminal' && 'bg-green-500/10 text-green-400'
                        )}>
                          {gateway.kind}
                        </span>
                        <StatusBadge
                          status={gateway.status}
                          pulse={gateway.status === 'online'}
                        />
                      </div>
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={gateway.status !== 'online'}
                    onClick={() => {
                      setSelectedGateway(gateway);
                      setShowTestModal(true);
                    }}
                  >
                    <Send className="w-3 h-3 mr-1" />
                    Test
                  </Button>
                </div>
              </div>

              {/* Details */}
              <div className="p-4 space-y-4">
                {/* Last Seen */}
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground flex items-center gap-1.5">
                    <Clock className="w-4 h-4" />
                    Last seen
                  </span>
                  <span className="font-mono text-xs">{formatLastSeen(gateway.lastSeen)}</span>
                </div>

                {/* Capabilities */}
                <div>
                  <p className="text-xs text-muted-foreground mb-2">Capabilities</p>
                  <div className="flex flex-wrap gap-1.5">
                    {gateway.capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="px-2 py-0.5 rounded bg-muted text-xs font-mono"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Bindings */}
                <div>
                  <p className="text-xs text-muted-foreground mb-2">
                    Bindings ({bindings.length})
                  </p>
                  {bindings.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No active bindings</p>
                  ) : (
                    <div className="space-y-1">
                      {bindings.slice(0, 3).map((binding) => (
                        <div
                          key={binding.bindingId}
                          className="flex items-center justify-between text-xs"
                        >
                          <span className="font-mono text-primary">{binding.projectId}</span>
                          <span className="text-muted-foreground">{binding.bindingId}</span>
                        </div>
                      ))}
                      {bindings.length > 3 && (
                        <p className="text-xs text-muted-foreground">
                          +{bindings.length - 3} more
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Test Message Modal */}
      {showTestModal && selectedGateway && (
        <TestMessageModal
          gateway={selectedGateway}
          onClose={() => {
            setShowTestModal(false);
            setSelectedGateway(null);
          }}
        />
      )}
    </div>
  );
}

function TestMessageModal({
  gateway,
  onClose,
}: {
  gateway: Gateway;
  onClose: () => void;
}) {
  const [channelId, setChannelId] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const toasts = useToast();

  const { mutate: doSendMessage, isPending } = useApiMutation(sendMessage);

  const handleSend = async () => {
    setStatus('sending');
    setErrorMessage('');

    try {
      await doSendMessage({
        gatewayId: gateway.gatewayId,
        channelId: gateway.kind === 'discord' ? channelId : undefined,
        content: message,
      });
      setStatus('success');
      toasts.success(`Test message sent via ${gateway.gatewayId}`);
    } catch (err) {
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send message');
      toasts.error('Failed to send test message');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
        <div className="p-6 border-b border-border">
          <h2 className="text-lg font-semibold">Send Test Message</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Send a test message through <span className="font-mono text-primary">{gateway.gatewayId}</span>
          </p>
        </div>

        <div className="p-6 space-y-4">
          {gateway.kind === 'discord' && (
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

          <div>
            <label className="block text-sm font-medium mb-2">Message</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Hello from Rex Control!"
              rows={3}
              className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring resize-none"
            />
          </div>

          {/* Status */}
          {status !== 'idle' && (
            <div className={cn(
              'flex items-center gap-2 p-3 rounded-md text-sm',
              status === 'sending' && 'bg-muted/50',
              status === 'success' && 'bg-status-healthy/10 text-status-healthy',
              status === 'error' && 'bg-status-error/10 text-status-error'
            )}>
              {status === 'sending' && (
                <>
                  <div className="w-4 h-4 border-2 border-muted-foreground border-t-transparent rounded-full animate-spin" />
                  <span>Sending message...</span>
                </>
              )}
              {status === 'success' && (
                <>
                  <CheckCircle className="w-4 h-4" />
                  <span>Message sent successfully</span>
                </>
              )}
              {status === 'error' && (
                <>
                  <XCircle className="w-4 h-4" />
                  <span>{errorMessage || 'Failed to send message'}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="p-6 border-t border-border flex justify-end gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={handleSend}
            disabled={!message || isPending || (gateway.kind === 'discord' && !channelId)}
          >
            <MessageSquare className="w-4 h-4 mr-2" />
            {isPending ? 'Sending...' : 'Send Message'}
          </Button>
        </div>
      </div>
    </div>
  );
}

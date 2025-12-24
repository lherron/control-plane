import { useState, useEffect, useCallback, useRef } from 'react';
import { getAuthToken, getSessionEventsStreamUrl } from '@/lib/api-client';
import type { SessionEvent } from '@/types/api';

interface UseSessionEventsOptions {
  enabled?: boolean;
  maxEvents?: number;
}

interface UseSessionEventsResult {
  events: SessionEvent[];
  isConnected: boolean;
  isConnecting: boolean;
  error: Error | null;
  clearEvents: () => void;
}

export function useSessionEvents(
  sessionId: string | null,
  options: UseSessionEventsOptions = {}
): UseSessionEventsResult {
  const { enabled = true, maxEvents = 500 } = options;

  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);

  const clearEvents = useCallback(() => {
    setEvents([]);
  }, []);

  useEffect(() => {
    if (!sessionId || !enabled) {
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError(new Error('Not authenticated'));
      return;
    }

    setIsConnecting(true);
    setError(null);

    // Build URL with auth token as query param (EventSource doesn't support headers)
    const baseUrl = getSessionEventsStreamUrl(sessionId);
    const url = `${baseUrl}?token=${encodeURIComponent(token)}`;

    const eventSource = new EventSource(url);
    eventSourceRef.current = eventSource;

    eventSource.onopen = () => {
      setIsConnected(true);
      setIsConnecting(false);
      setError(null);
    };

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as SessionEvent;
        setEvents((prev) => {
          const updated = [data, ...prev];
          // Limit the number of stored events
          return updated.slice(0, maxEvents);
        });
      } catch (err) {
        console.error('Failed to parse SSE event:', err);
      }
    };

    eventSource.onerror = () => {
      setIsConnected(false);
      setIsConnecting(false);
      // EventSource will auto-reconnect, but we track the error state
      if (eventSource.readyState === EventSource.CLOSED) {
        setError(new Error('Connection closed'));
      }
    };

    return () => {
      eventSource.close();
      eventSourceRef.current = null;
      setIsConnected(false);
      setIsConnecting(false);
    };
  }, [sessionId, enabled, maxEvents]);

  return {
    events,
    isConnected,
    isConnecting,
    error,
    clearEvents,
  };
}

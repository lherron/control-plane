import { useState, useEffect, useCallback, useRef } from 'react';
import { ApiError } from '@/lib/api-client';
import { useAuth } from '@/contexts/AuthContext';

interface UseApiDataOptions {
  // Polling interval in ms (0 = no polling)
  pollingInterval?: number;
  // Whether to fetch immediately on mount
  immediate?: boolean;
}

interface UseApiDataResult<T> {
  data: T | null;
  isLoading: boolean;
  isRefetching: boolean;
  error: Error | null;
  refetch: () => Promise<void>;
  mutate: (data: T | ((prev: T | null) => T)) => void;
}

export function useApiData<T>(
  fetcher: () => Promise<T>,
  options: UseApiDataOptions = {}
): UseApiDataResult<T> {
  const { pollingInterval = 0, immediate = true } = options;
  const { logout } = useAuth();

  const [data, setData] = useState<T | null>(null);
  const [isLoading, setIsLoading] = useState(immediate);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Keep track of the latest fetcher to avoid stale closures
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const fetch = useCallback(async (isRefetch = false) => {
    try {
      if (isRefetch) {
        setIsRefetching(true);
      } else {
        setIsLoading(true);
      }
      setError(null);
      const result = await fetcherRef.current();
      setData(result);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Handle 401 by logging out
      if (error instanceof ApiError && error.isUnauthorized) {
        logout();
        return;
      }

      setError(error);
    } finally {
      setIsLoading(false);
      setIsRefetching(false);
    }
  }, [logout]);

  const refetch = useCallback(() => fetch(true), [fetch]);

  // Initial fetch
  useEffect(() => {
    if (immediate) {
      fetch(false);
    }
  }, [fetch, immediate]);

  // Polling
  useEffect(() => {
    if (pollingInterval <= 0) return;

    const interval = setInterval(() => fetch(true), pollingInterval);
    return () => clearInterval(interval);
  }, [fetch, pollingInterval]);

  // Manual data mutation
  const mutate = useCallback((update: T | ((prev: T | null) => T)) => {
    setData((prev) => (typeof update === 'function' ? (update as (prev: T | null) => T)(prev) : update));
  }, []);

  return {
    data,
    isLoading,
    isRefetching,
    error,
    refetch,
    mutate,
  };
}

// Simpler version for one-time fetches (like form submissions)
export function useApiMutation<TArgs, TResult>(
  mutationFn: (args: TArgs) => Promise<TResult>
) {
  const { logout } = useAuth();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const mutate = useCallback(
    async (args: TArgs): Promise<TResult | null> => {
      try {
        setIsLoading(true);
        setError(null);
        const result = await mutationFn(args);
        return result;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));

        if (error instanceof ApiError && error.isUnauthorized) {
          logout();
          return null;
        }

        setError(error);
        throw error;
      } finally {
        setIsLoading(false);
      }
    },
    [mutationFn, logout]
  );

  const reset = useCallback(() => {
    setError(null);
  }, []);

  return {
    mutate,
    isLoading,
    isPending: isLoading, // Alias for consistency with React Query
    error,
    reset,
  };
}

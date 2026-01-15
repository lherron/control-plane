import { useAuth } from '@/contexts/AuthContext';
import { ApiError } from '@/lib/api-client';
import {
	type QueryKey,
	type UseQueryOptions,
	type UseQueryResult,
	useQuery,
} from '@tanstack/react-query';

export function useApiQuery<TData>(
	queryKey: QueryKey,
	queryFn: () => Promise<TData>,
	options: Omit<UseQueryOptions<TData, Error, TData, QueryKey>, 'queryKey' | 'queryFn'> = {},
): UseQueryResult<TData, Error> {
	const { logout } = useAuth();

	return useQuery({
		queryKey,
		queryFn: async () => {
			try {
				return await queryFn();
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				if (error instanceof ApiError && error.isUnauthorized) {
					logout();
				}
				throw error;
			}
		},
		...options,
	});
}

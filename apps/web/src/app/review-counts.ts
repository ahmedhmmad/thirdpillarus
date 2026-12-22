import { useQuery } from '@tanstack/react-query';
import type { ReviewCounts } from '@bms/shared';
import { api } from '../api/client';

/** Open review items per kind across `countryIds` (the caller reads the queue in each). Under ['review'], so every decision refreshes it. */
export function useReviewCounts(countryIds: string[], mine = false) {
  return useQuery({
    queryKey: ['review', 'counts', countryIds.join(','), mine],
    queryFn: () => {
      const p = new URLSearchParams();
      if (countryIds.length > 1) p.set('countryIds', countryIds.join(','));
      if (mine) p.set('mine', 'true');
      const qs = p.toString();
      return api<ReviewCounts>(`/api/review/counts${qs ? `?${qs}` : ''}`, { headers: { 'x-country-id': countryIds[0]! } });
    },
    enabled: countryIds.length > 0,
    staleTime: 30_000,
    retry: false,
  });
}

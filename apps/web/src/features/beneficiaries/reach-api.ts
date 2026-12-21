import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Tone } from '../../ui/Badge';
import { statusTone } from '../messages/messages-api';
import type { HouseholdReach, ReachPerson } from './types';

export const reachKey = (householdId: string) => ['reach', householdId] as const;

/** The reach read. Only when the caller may read it (`beneficiaries`); a reply that is not the reach shape (a server that does not have it) counts as no data. */
export function useReach(householdId: string, countryId: string, enabled: boolean) {
  return useQuery({
    queryKey: reachKey(householdId),
    enabled,
    retry: false,
    queryFn: async (): Promise<HouseholdReach | null> => {
      const r = await api<HouseholdReach>(`/api/households/${encodeURIComponent(householdId)}/reach`, { headers: { 'x-country-id': countryId } });
      return Array.isArray(r?.persons) ? r : null;
    },
  });
}

/** What a message's row says under its chip. A message that was not sent says why, shortly: "Not sent: no consent". */
export function notSentKey(status: string, reason: string | null): { key: string; reason: string } | null {
  return status === 'suppressed' && reason ? { key: 'reach.notSent', reason } : null;
}

export const messageTone = (status: string): Tone => statusTone(status);

export const personName = (p: Pick<ReachPerson, 'nameAr' | 'nameEn'> | undefined, lang: string): string =>
  (lang === 'ar' ? p?.nameAr ?? p?.nameEn : p?.nameEn ?? p?.nameAr) ?? '';

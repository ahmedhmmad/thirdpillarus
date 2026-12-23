import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

export interface Me {
  id: string;
  email: string;
  name_ar: string | null;
  name_en: string;
  locale: 'ar' | 'en';
  isSystemAdmin: boolean;
  countries: Array<{ countryId: string; code: string; roles: string[]; permissions: string[] }>;
  /** Locked countries the person may unlock and otherwise cannot open. */
  lockedCountries?: string[];
}

/** Fetched once by the shell and cached for the session, so it does not count against a screen's load budget. */
export const useMe = () =>
  useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me'), staleTime: Infinity, retry: false });

export const hasPermission = (me: Me | undefined, p: string): boolean =>
  Boolean(me?.countries?.some((c) => c.permissions.includes(p)));

export const countriesWith = (me: Me | undefined, p: string) => me?.countries.filter((c) => c.permissions.includes(p)) ?? [];

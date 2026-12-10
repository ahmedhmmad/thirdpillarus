import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export interface Page<T> { items: T[]; nextCursor: string | null }

export interface CountryRow {
  id: string; code: string; nameAr: string; nameEn: string; currency: string; phoneCode: string; timeZone: string;
  settings: Record<string, unknown>; lockedAt: string | null;
}

/** One page of a list endpoint (the first 200 rows; the screens here are admin lists). */
export const useList = <T,>(key: string, path: string, staleTime = 0) =>
  useQuery({ queryKey: [key], queryFn: () => api<Page<T>>(`${path}?limit=200`), staleTime });

export const useCountries = () => useList<CountryRow>('countries', '/api/countries', 30 * 60_000);

export const nameFor = (row: { nameAr?: string | null; nameEn: string }, lang: string): string =>
  (lang === 'ar' && row.nameAr) || row.nameEn;

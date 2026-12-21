import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { formatDate, type Lang } from '../../i18n/format';

/** What POST /api/consent-migration/dry-run answers (apps/api consent-migration.service DryRunView). */
export interface DryRunSummary {
  totalBeneficiaries: number; eligible: number; validPhone: number; alreadyConsented: number; optedOut: number; missingPhone: number; invalidPhone: number;
  notEligible: number; sharedWithinHousehold: number; sharedAcrossHouseholds: number; sharedAcrossNumbers: number; relativeNumber: number; ambiguous: number;
  exceptionResolved: number; toGrant: number; partlyOptedOutTuples: number;
}
export interface DryRun { dryRunId: string; countryId: string; cutoff: string; hash: string; summary: DryRunSummary; csv: string }

export interface Batch {
  id: string; countryId: string; label: string; cutoff: string; status: 'dry_run' | 'queued' | 'applied' | 'superseded'; undone: boolean;
  events: { granted: number; withdrawn: number }; createdAt: string; appliedAt: string | null;
}

export interface ConsentException {
  id: string; countryId: string; kind: string; status: 'open' | 'resolved'; batchId: string | null; personId: string | null; maskedPhone: string | null;
  householdIds: string[]; persons: Array<{ personId: string; householdId: string | null; refCode: string | null; name: string | null }>;
  resolution: { arrangement?: string; note?: string | null; granted?: number } | null; createdAt: string; resolvedAt: string | null;
}

/** The summary row that has a downloadable list, and the dry-run category it lists. */
export const LISTS: Partial<Record<keyof DryRunSummary, string>> = {
  toGrant: 'grant', alreadyConsented: 'already_consented', optedOut: 'opted_out', missingPhone: 'no_phone', invalidPhone: 'invalid_phone', notEligible: 'not_eligible',
  sharedAcrossHouseholds: 'shared_across_households', relativeNumber: 'relative_number', ambiguous: 'ambiguous', exceptionResolved: 'exception_resolved',
};

/** The rows of the result table, in reading order. `strong` rows are the headline numbers. */
export const ROWS: Array<{ key: keyof DryRunSummary; strong?: boolean }> = [
  { key: 'totalBeneficiaries', strong: true }, { key: 'eligible' }, { key: 'validPhone' }, { key: 'toGrant', strong: true }, { key: 'alreadyConsented' }, { key: 'optedOut' },
  { key: 'missingPhone' }, { key: 'invalidPhone' }, { key: 'notEligible' }, { key: 'sharedWithinHousehold' }, { key: 'sharedAcrossHouseholds' }, { key: 'relativeNumber' },
  { key: 'ambiguous' }, { key: 'exceptionResolved' },
];

export const BATCHES_KEY = ['consent-migration', 'batches'] as const;
export const useBatches = () => useQuery({ queryKey: BATCHES_KEY, queryFn: () => api<Batch[]>('/api/consent-migration/batches'), retry: false });

export const exceptionsKey = (countryId: string, status: 'open' | 'resolved') => ['consent-exceptions', countryId, status] as const;
export const useExceptions = (countryId: string, status: 'open' | 'resolved') =>
  useQuery({
    queryKey: exceptionsKey(countryId, status),
    queryFn: () => api<ConsentException[]>(`/api/consent-exceptions?status=${status}`, { headers: { 'x-country-id': countryId } }),
    retry: false,
  });

/** A time in the viewer's zone. */
export const whenText = (iso: string, lang: Lang): string => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return formatDate(new Date(iso), tz, tz, lang);
};

const BOM = String.fromCharCode(0xfeff);

/** Saves text as a file in the browser (the lists are masked; nothing here is stored). */
export function downloadCsv(name: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([BOM + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

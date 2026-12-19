import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InvitationConsentLevel, InvitationRowProblem, InvitationStatus } from '@bms/shared';
import { api } from '../../api/client';
import type { Page } from '../../api/hooks';
import { formatDate, type Lang } from '../../i18n/format';
import type { Tone } from '../../ui/Badge';

/** What GET /api/invitations answers (apps/api invitations.service). */
export interface InvitationRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  language: 'ar' | 'en';
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
  sentBy: { id: string; name: string } | null;
  channels: string[];
  consentLevel: InvitationConsentLevel | null;
  openedCount: number;
  lastStep: number | null;
  cancelReason: string | null;
  replaced: boolean;
  householdId: string | null;
  householdRef: string | null;
  message: { status: string; suppressReason: string | null; holdReason: string | null } | null;
  canAct: boolean;
}

export interface RowInput { name: string; phone?: string; email?: string; language: 'ar' | 'en'; consentLevel: InvitationConsentLevel }
export interface RowCheck { row: number; problem: InvitationRowProblem | null }
export interface BulkResult { accepted: number; refused: Array<{ row: number; reason: InvitationRowProblem }> }

/** The statuses as the prototype lists them, in its order. */
export const STATUSES: readonly InvitationStatus[] = ['queued', 'sent', 'delivered', 'failed', 'opened', 'started', 'submitted', 'expired', 'cancelled'];
export const TOTAL_STEPS = 4;
export const MAX_ROWS = 200;

/** Status chip colours follow Invitations.dc.html: Sent blue-grey, Opened and Started sand, Submitted navy, Expired and Cancelled grey, Failed red. */
export function statusTone(status: InvitationStatus): Tone {
  switch (status) {
    case 'submitted': return 'solid';
    case 'opened': case 'started': case 'queued': return 'warn';
    case 'failed': return 'danger';
    case 'sent': case 'delivered': return 'info';
    default: return 'muted';
  }
}

const headers = (countryId: string) => ({ 'x-country-id': countryId });

export function useInvitations(countryId: string, status: string, q: string) {
  return useInfiniteQuery({
    queryKey: ['invitations', countryId, status, q],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (status) p.set('status', status);
      if (q.trim()) p.set('q', q.trim());
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<InvitationRow>>(`/api/invitations?${p}`, { headers: headers(countryId) });
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

export const useInvitationCounts = (countryId: string) =>
  useQuery({ queryKey: ['invitation-counts', countryId], queryFn: () => api<Record<string, number>>('/api/invitations/counts', { headers: headers(countryId) }), retry: false });

/** After anything that changes an invitation: the list and the counts are read again. */
export function useRefreshInvitations(countryId: string) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['invitations', countryId] }), qc.invalidateQueries({ queryKey: ['invitation-counts', countryId] })]);
}

export const createInvitation = (countryId: string, key: string, input: RowInput) =>
  api<{ id: string; status: InvitationStatus }>('/api/invitations', { method: 'POST', headers: { ...headers(countryId), 'Idempotency-Key': key }, json: input });
export const checkInvitations = (countryId: string, rows: RowInput[]) =>
  api<RowCheck[]>('/api/invitations/check', { method: 'POST', headers: headers(countryId), json: { rows } });
export const sendBulk = (countryId: string, key: string, rows: RowInput[]) =>
  api<BulkResult>('/api/invitations/bulk', { method: 'POST', headers: { ...headers(countryId), 'Idempotency-Key': key }, json: { rows } });
export const resendInvitation = (countryId: string, id: string) =>
  api<{ id: string }>(`/api/invitations/${encodeURIComponent(id)}/resend`, { method: 'POST', headers: headers(countryId), json: {} });
export const cancelInvitation = (countryId: string, id: string, reason: string) =>
  api<{ ok: true }>(`/api/invitations/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: headers(countryId), json: { reason } });
export const fetchLink = (countryId: string, id: string) =>
  api<{ link: string; expiresAt: string }>(`/api/invitations/${encodeURIComponent(id)}/link`, { method: 'POST', headers: headers(countryId), json: {} });

export function useAction<A, R>(fn: (arg: A) => Promise<R>, onDone?: (r: R, arg: A) => void) {
  return useMutation({ mutationFn: fn, ...(onDone ? { onSuccess: onDone } : {}) });
}

/** A day in the viewer's zone (the list shows dates, the API holds instants). */
export function dayText(iso: string, lang: Lang): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return formatDate(new Date(iso), tz, tz, lang);
}

// ---- pasted lists

const HEADER = /^(name|الاسم)\b/i;

/** One person per line: name, number, email, split by a tab, a semicolon or a comma. A header line is skipped; quotes around a part are removed. */
export function parseRows(text: string, defaults: Pick<RowInput, 'language' | 'consentLevel'>): RowInput[] {
  const out: RowInput[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const parts = line.split(/\t|;|,/).map((p) => p.trim().replace(/^"(.*)"$/, '$1').trim());
    if (i === 0 && HEADER.test(parts[0] ?? '')) continue;
    const [name = '', second = '', third = ''] = parts;
    // a part with an @ is the email wherever it stands
    const email = [second, third].find((p) => p.includes('@')) ?? '';
    const phone = [second, third].find((p) => p && !p.includes('@')) ?? '';
    out.push({ name, ...(phone ? { phone } : {}), ...(email ? { email } : {}), ...defaults });
  }
  return out;
}

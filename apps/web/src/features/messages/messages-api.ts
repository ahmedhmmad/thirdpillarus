import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Page } from '../../api/hooks';
import { formatDate, formatNumber, localeFor, type Lang } from '../../i18n/format';
import type { Tone } from '../../ui/Badge';
import type { HouseholdRow } from '../beneficiaries/types';

/** What GET /api/messages answers (apps/api messaging messages.service). A row never carries a message body or a full number. */
export interface MessageRow {
  id: string;
  maskedPhone: string | null;
  purpose: string | null;
  /** The name of an email staff sent by hand (no purpose). */
  emailTemplate?: string | null;
  channel: 'whatsapp' | 'sms' | 'email';
  status: string;
  suppressReason: string | null;
  holdReason: string | null;
  notBefore: string | null;
  outcomeUnknown: boolean;
  costMicros: number | null;
  estCostMicros: number | null;
  language: 'ar' | 'en' | null;
  invitation: boolean;
  householdRef: string | null;
  fallbackOf: string | null;
  createdAt: string;
  sentAt: string | null;
  final: boolean;
  canResend: boolean;
  canSendOtherChannel: boolean;
}
export interface TimelineEvent { at: string; kind: 'queued' | 'handed_over' | 'status' | 'confirmed' | 'suppressed' | 'fallback'; status?: string; reason?: string; channel?: string; messageId?: string }
export interface MessageDetail extends MessageRow { lastError: string | null; timeline: TimelineEvent[] }
export interface ReplyRow { id: string; maskedPhone: string | null; channel: 'whatsapp' | 'sms'; body: string | null; receivedAt: string; unknownNumber: boolean; assignable: boolean; earlierIds: string[] }
export interface TemplateRow { contentSid: string; name: string; language: string; variables: string[]; whatsappState: string; usedFor: Array<{ purpose: string; language: string }> }
export interface QueueResult { outboxId: string; status: 'queued' | 'suppressed'; reason?: string }

/** The lists inside the Recent messages card. The templates are a view of their own (/messages?tab=templates). */
export const TABS = ['sent', 'queued', 'attention', 'replies'] as const;
export type Tab = (typeof TABS)[number];
export const PURPOSES = ['invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder'] as const;
export const TAB_STATUSES: Record<'sent' | 'queued' | 'attention', readonly string[]> = {
  sent: ['accepted', 'sent', 'delivered', 'read'],
  queued: ['queued', 'processing'],
  attention: ['failed', 'undelivered', 'suppressed', 'awaiting_investigation'],
};
/** The one place to edit a template: Twilio's Content Template Builder. */
export const TWILIO_TEMPLATES_URL = 'https://console.twilio.com/us1/develop/sms/content-template-builder';

export interface Filters { status: string; purpose: string; channel: string; from: string; to: string }
export const NO_FILTERS: Filters = { status: '', purpose: '', channel: '', from: '', to: '' };

/** Status chip colours follow Communications.dc.html: Read navy, Delivered blue-grey, Scheduled (waiting) sand, Failed red. */
export function statusTone(status: string): Tone {
  switch (status) {
    case 'read': return 'solid';
    case 'delivered': case 'sent': case 'accepted': return 'info';
    case 'queued': case 'processing': return 'warn';
    case 'failed': case 'undelivered': case 'awaiting_investigation': return 'danger';
    default: return 'muted';
  }
}

/** Micro-dollars as dollars, two to four decimals ($0.0050 stays readable). A cost not known yet is an em dash. */
export function costText(micros: number | null, lang: Lang): string {
  if (micros === null) return '—';
  return `$${new Intl.NumberFormat(localeFor(lang), { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(micros / 1_000_000)}`;
}

/** A month's total: whole cents are enough. */
export const dollarsText = (micros: number, lang: Lang): string => `$${new Intl.NumberFormat(localeFor(lang), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(micros / 1_000_000)}`;
/** A whole percentage; nothing sent yet is an em dash, not 0%. */
export const percentText = (part: number, of: number, lang: Lang): string => (of === 0 ? '—' : `${formatNumber(Math.round((part / of) * 100), lang)}%`);

/** A time in the viewer's zone. */
export function whenText(iso: string, lang: Lang): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return formatDate(new Date(iso), tz, tz, lang);
}

const headers = (countryId: string) => ({ 'x-country-id': countryId });

/** The list for one tab (or, on Needs attention and the others, one status), newest first, a page at a time. */
export function useMessages(countryId: string, tab: 'sent' | 'queued' | 'attention', f: Filters) {
  return useInfiniteQuery({
    queryKey: ['messages', countryId, tab, f],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ tab, limit: '50' });
      for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<MessageRow>>(`/api/messages?${p}`, { headers: headers(countryId) });
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

/** What GET /api/messages/summary answers: this month in the country's own zone. */
export interface MessagesSummary {
  sent: number; delivered: number; failed: number; whatsapp: number; sms: number; costMicros: number;
  sentByPurpose: Record<string, number>;
  quietStart: string; quietEnd: string; paused: boolean; countryLocked: boolean;
  providers: Record<'whatsapp' | 'sms', 'connected' | 'unavailable' | 'not_set'>;
}
export const useMessagesSummary = (countryId: string) =>
  useQuery({ queryKey: ['messages-summary', countryId], queryFn: () => api<MessagesSummary>('/api/messages/summary', { headers: headers(countryId) }), retry: false });

export function useReplies(countryId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ['message-replies', countryId],
    queryFn: ({ pageParam }) => api<Page<ReplyRow>>(`/api/messages/replies?${new URLSearchParams({ limit: '50', ...(pageParam ? { cursor: pageParam } : {}) })}`, { headers: headers(countryId) }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    retry: false,
  });
}

export const useMessage = (countryId: string, id: string) =>
  useQuery({ queryKey: ['message', countryId, id], queryFn: () => api<MessageDetail>(`/api/messages/${encodeURIComponent(id)}`, { headers: headers(countryId) }), retry: false });

export const useTemplates = (countryId: string, enabled: boolean) =>
  useQuery({ queryKey: ['message-templates', countryId], queryFn: () => api<TemplateRow[]>('/api/messaging/templates', { headers: headers(countryId) }), enabled, retry: false });

export const messageHeaders = headers;

/** One message type's settings for a country (GET /api/messaging/types). `repeat` is only the distribution reminder's. */
export interface TypeSetting { purpose: string; enabled: boolean; timing: string; repeat?: string; templateMapped: boolean; byEmail?: boolean }
export interface TypeChange { purpose: string; enabled: boolean; timing: string; repeat?: string }

export const useTypeSettings = (countryId: string) =>
  useQuery({ queryKey: ['message-types', countryId], queryFn: () => api<TypeSetting[]>(`/api/messaging/types?${new URLSearchParams({ countryId })}`, { headers: headers(countryId) }), retry: false });

/** One change at a time; the answer is the whole list, so the screen shows what the server now holds. */
export const saveTypeSetting = (countryId: string, c: TypeChange) =>
  api<TypeSetting[]>('/api/messaging/types', { method: 'PUT', headers: headers(countryId), json: { countryId, ...c } });

/** Links a reply from a shared or unknown number, and the earlier ones ticked, to a household of the working country (its head is the person). */
export const assignReply = (countryId: string, id: string, householdId: string, alsoInboundIds: string[]) =>
  api<{ linked: number }>(`/api/messaging/inbound/${encodeURIComponent(id)}/household`, { method: 'PUT', headers: headers(countryId), json: { countryId, householdId, alsoInboundIds } });

/** The Beneficiaries search (GET /api/households?q=), for choosing the family of a reply. Asks only once something is typed. */
export const useHouseholdSearch = (countryId: string, q: string) =>
  useQuery({
    queryKey: ['households', countryId, { q }],
    queryFn: () => api<Page<HouseholdRow>>(`/api/households?${new URLSearchParams({ q, limit: '20' })}`, { headers: headers(countryId) }),
    enabled: q.trim().length >= 2,
    retry: false,
  });

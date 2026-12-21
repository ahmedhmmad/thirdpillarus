import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import { formatDate, type Lang } from '../../i18n/format';

/** What GET /api/messaging/settings answers (apps/api messaging settings.controller). Secrets are never in it, only masks. */
export interface HistoryItem {
  id: string; configVersion: number; activatedAt: string; activatedByName: string | null;
}
export interface ConfigView {
  configVersion: number;
  accountSid: string | null;
  apiKeySid: string | null;
  apiKeySecretMask: string | null;
  authTokenMask: string | null;
  turnstileSiteKey: string | null;
  turnstileSecretMask: string | null;
  globalPaused: boolean;
  lastValidatedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  history: HistoryItem[];
}
export interface Sender { sid: string; kind: string; address: string | null; state: string; lastSeenAt: string }
export interface Template { contentSid: string; name: string; language: string; variables: string[]; body: string | null; whatsappState: string; lastSeenAt: string }
export interface CountryMappings {
  countryId: string; code: string; whatsappSenderSid: string | null; smsSenderSid: string | null;
  mappings: Array<{ purpose: string; language: string; contentSid: string }>;
}
/** A mapping that needs attention. A sender flag has no purpose and no language: the sender belongs to the country. */
export interface Flag {
  countryId: string; purpose: string | null; language: string | null; kind: 'template' | 'whatsapp_sender' | 'sms_sender'; ref: string; state: string;
}
export interface Settings extends ConfigView { senders: Sender[]; templates: Template[]; countries: CountryMappings[]; flags: Flag[] }

export interface ConnectionTest {
  ok: boolean;
  apiKey: Array<{ endpoint: string; ok: boolean; status: number; hint?: string }>;
  authToken: { ok: boolean; status: number };
  signatureOk: boolean;
}
export interface SyncResult { ok: boolean; senders: number; templates: number; sendersMissing: number; templatesMissing: number; error?: string }

export const SETTINGS_KEY = ['messaging-settings'] as const;
export const BASE = '/api/messaging/settings';

export const useSettings = () => useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api<Settings>(BASE), retry: false });

/** Put a fresh configuration view into the cached settings (the senders and mappings stay), then refetch the rest. */
export function useApplyView() {
  const qc = useQueryClient();
  return async (view: ConfigView) => {
    qc.setQueryData<Settings>(SETTINGS_KEY, (old) => (old ? { ...old, ...view } : old));
    await qc.invalidateQueries({ queryKey: SETTINGS_KEY });
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}T/;

/**
 * The text of a refused request in the user's language. Times in params (`at`, `activatedAt`) are shown in the viewer's zone,
 * and a `config_changed` with no name (the person is only known for credential saves) reads "Another admin".
 */
export function useErrorText(): (e: unknown) => string {
  const { t, i18n } = useTranslation();
  return (e) => messagingErrorText(e, t, i18n.language === 'ar' ? 'ar' : 'en');
}

export function messagingErrorText(e: unknown, t: TFunction, lang: Lang): string {
  const r = refusal(e);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.vars)) if (ISO.test(v)) extra[k] = formatDate(new Date(v), tz, tz, lang);
  if (r.code === 'config_changed' && !r.vars.byName) extra.byName = t('messaging.anotherAdmin');
  return apiErrorText(e, t, extra);
}

/** A time in the viewer's zone, or `never`. */
export const whenText = (iso: string | null, lang: Lang, never: string): string => {
  if (!iso) return never;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return formatDate(new Date(iso), tz, tz, lang);
};

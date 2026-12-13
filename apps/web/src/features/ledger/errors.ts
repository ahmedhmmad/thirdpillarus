import { ApiError } from '../../api/client';
import { formatDay, type Lang } from '../../i18n/format';

export interface ErrorText {
  key: string;
  vars: Record<string, string>;
}

const NO_WAKALAH_REASONS = ['revoked_since', 'scope_not_covered', 'none_on_date'] as const;
type NoWakalahReason = (typeof NO_WAKALAH_REASONS)[number];

/**
 * The i18n key and values for a ledger write refused with 422 no_wakalah (receipts and opening balances, rulings R12
 * and R23), one text per `reason`, filled from the API's structured fields. Never the server's English text. Other
 * errors return null (the caller falls back to its general mapping). `t` translates the wakalah scope name.
 */
export function noWakalahText(e: unknown, lang: Lang, t: (key: string) => string): ErrorText | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== 'object') return null;
  const b = e.body as { error?: unknown; reason?: unknown; date?: unknown; revokedOn?: unknown; scope?: unknown };
  if (b.error !== 'no_wakalah') return null;
  const reason: NoWakalahReason = NO_WAKALAH_REASONS.includes(b.reason as NoWakalahReason) ? (b.reason as NoWakalahReason) : 'none_on_date';
  const day = (v: unknown) => (typeof v === 'string' ? formatDay(v, lang) : '');
  return {
    key: `ledger.err.noWakalah.${reason}`,
    vars: {
      date: day(b.date),
      revokedOn: day(b.revokedOn),
      scope: typeof b.scope === 'string' ? t(`intake.wakalah.scope.${b.scope}`) : '',
    },
  };
}

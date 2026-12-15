import { CURRENCY_DIGITS, type CurrencyCode } from '@bms/shared';
import { ApiError } from '../../api/client';
import type { Text } from './log-model';

/** GET /api/persons/:id/money, the parts the Profile reads. */
export interface ProfileMoney {
  totals: { usd: string; byCurrency: Array<{ currency: CurrencyCode; amount: string }>; events: number; lastEventDate: string | null; pendingRateCount: number };
  held: Array<{ currency: CurrencyCode; held: string; payoutDue: string; closed: boolean }>;
  heldUsdApprox: string | null;
}

type NameRef = { id: string; nameAr: string | null; nameEn: string | null };

/** One row of GET /api/households/:id/assistance. */
export interface HistoryRow {
  id: string;
  personId: string;
  type: string;
  typeOther: string | null;
  method: string;
  amount: string;
  currency: CurrencyCode;
  usdAmount: string | null;
  fund: 'zakat' | 'sadaqah';
  fundingSource: 'pool' | 'held_trust';
  eventDate: string;
  status: 'recorded' | 'reversed';
  flags: Array<'pending_rate' | 'needs_review' | 'duplicate'>;
  reversesEventId: string | null;
  program: { id: string; nameAr: string; nameEn: string };
  person: NameRef;
  collectedBy: NameRef;
  loggedBy: { id: string; nameAr: string | null; nameEn: string } | null;
  /** The distribution the aid was collected at; null for a manual entry. */
  distributionId?: string | null;
  distributionTitle?: string | null;
}

/** "$1,860.00" from a decimal string. */
export const dollars = (amount: string): string => {
  const neg = amount.startsWith('-');
  const [i = '0', f = '00'] = (neg ? amount.slice(1) : amount).split('.');
  return `${neg ? '-' : ''}$${new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(i))}.${f}`;
};

/** "6,882.00" from a decimal string (grouped, the currency's own decimals kept). */
export const grouped = (amount: string): string => {
  const neg = amount.startsWith('-');
  const [i = '0', f] = (neg ? amount.slice(1) : amount).split('.');
  return `${neg ? '-' : ''}${new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(i))}${f !== undefined ? `.${f}` : ''}`;
};

const minorOf = (amount: string, digits: number): bigint => {
  const [i = '0', f = ''] = amount.split('.');
  return BigInt(i + f.padEnd(digits, '0').slice(0, digits));
};

/**
 * The average rate behind a total, "local units per 1 USD" to 2 decimals (half up): the local total over the stored USD total.
 * Null when either is zero (nothing to average) or the local currency is USD.
 */
export function averageRate(local: string, currency: CurrencyCode, usd: string): string | null {
  if (currency === 'USD') return null;
  const l = minorOf(local, CURRENCY_DIGITS[currency]);
  const u = minorOf(usd, 2);
  if (l <= 0n || u <= 0n) return null;
  // (l / 10^d) / (u / 100), in cents of local per USD
  const num = l * 10_000n;
  const den = u * 10n ** BigInt(CURRENCY_DIGITS[currency]);
  const cents = (2n * num + den) / (2n * den);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/** Who may ask for a reversal: the same permissions POST /api/reversals accepts. */
export const REVERSAL_REQUESTERS = ['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'] as const;
export const canRequestReversal = (perms: readonly string[]): boolean => REVERSAL_REQUESTERS.some((p) => perms.includes(p));
/** Only a recorded original can be reversed: not a reversed one, not a reversal row. */
export const isReversible = (r: Pick<HistoryRow, 'status' | 'reversesEventId'>): boolean => r.status === 'recorded' && r.reversesEventId === null;

/** The shared schema's minimum for a reversal reason. */
export const REASON_MIN = 10;
export const reasonTooShort = (reason: string): boolean => reason.trim().length < REASON_MIN;

/** Refusal codes of POST /api/reversals (and the decision call), each with its own key under `reversal.err.`. */
export const REVERSAL_ERROR_KEYS: Record<string, string> = {
  event_not_found: 'eventNotFound',
  journal_not_found: 'journalNotFound',
  reversal_not_found: 'reversalNotFound',
  not_reversible: 'notReversible',
  already_reversed: 'alreadyReversed',
  use_event: 'useEvent',
  reversal_open: 'reversalOpen',
  reversal_closed: 'reversalClosed',
  own_entry: 'ownEntry',
  same_approver: 'sameApprover',
  waiting_for_other_side: 'waitingForOtherSide',
  receipt_spent: 'receiptSpent',
  account_closed: 'accountClosed',
  insufficient_balance: 'insufficientBalance',
  idempotency_key_reused: 'keyReused',
  idempotency_key_required: 'keyRequired',
  validation_failed: 'validation',
};

type Fields = Record<string, unknown>;
const ROLE = (v: unknown): string => (v === 'finance' ? 'finance' : v === 'country_manager' ? 'manager' : 'none');
const SIDE_AS_ROLE = (v: unknown): string => (v === 'finance' ? 'finance' : 'manager');

/**
 * The text for a failed reversal request or decision, from the API's stable `error` code and structured fields (never its
 * English message). Variants are chosen from the fields, so "needs both a Country Manager and a Finance approval" names
 * the side the person already approved and the one still missing. `vars` are ICU select inputs for the text.
 */
export function reversalErrorText(e: unknown): Text {
  if (!(e instanceof ApiError)) return { key: 'reversal.err.network', vars: {} };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as Fields;
  const code = typeof b.error === 'string' ? b.error : '';
  const kind = b.targetKind === 'journal' || b.createdKind === 'journal' || b.journalKind ? 'journal' : 'event';
  const key = REVERSAL_ERROR_KEYS[code];
  if (code === 'validation_failed') {
    const issues = Array.isArray(b.issues) ? (b.issues as Array<{ code?: string }>) : [];
    if (issues[0]?.code === 'invalid_cursor') return { key: 'reversal.err.invalidCursor', vars: {} };
  }
  if (key) {
    return {
      key: `reversal.err.${key}`,
      vars: {
        kind,
        approved: SIDE_AS_ROLE(b.approvedSide),
        missing: ROLE(b.missingRole),
        approver: ROLE(b.approverRole),
        yourSide: SIDE_AS_ROLE(b.yourSide),
        state: b.yourSideState === 'not_needed' ? 'not_needed' : 'already_approved',
        status: b.status === 'rejected' ? 'rejected' : 'done',
        journal: b.journalKind === 'opening_balance' ? 'opening_balance' : 'receipt',
      },
    };
  }
  if (e.status === 404) return { key: 'reversal.err.eventNotFound', vars: { kind } };
  if (e.status === 403) return { key: 'reversal.err.forbidden', vars: {} };
  return { key: 'reversal.err.unknown', vars: {} };
}

/** The history list failing: a stale cursor says to reload from the first page; anything else is a general load failure. */
export function historyErrorText(e: unknown): Text {
  if (e instanceof ApiError && e.status === 422) {
    const issues = (e.body as { issues?: Array<{ code?: string }> } | undefined)?.issues;
    if (issues?.[0]?.code === 'invalid_cursor') return { key: 'history.err.invalidCursor', vars: {} };
  }
  if (e instanceof ApiError && e.status === 404) return { key: 'history.err.notFound', vars: {} };
  return { key: 'history.err.load', vars: {} };
}

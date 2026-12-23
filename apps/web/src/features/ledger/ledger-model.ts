import {
  CURRENCY_CODES, CURRENCY_DIGITS, MAX_AMOUNT_MINOR, Money, normalizeDigits, PAYOUT_METHODS, WAKALAH_SCOPES,
  type AssistanceMethod, type AssistanceType, type CurrencyCode, type JournalKind, type PayoutMethod, type WakalahScope,
} from '@bms/shared';
import { ApiError } from '../../api/client';
import { dateText, formatDay, type Lang } from '../../i18n/format';
import type { Tone } from '../../ui/Badge';
import type { Text } from '../assistance/log-model';
import { noWakalahText } from './errors';

// ---- API views (GET /api/ledger/holders, /ledger/persons/:id/journal, /ledger/counters), the parts the screens read

export type WakalahStatus = 'active' | 'future' | 'expired' | 'revoked';

export interface Balance { currency: CurrencyCode; held: string; payoutDue: string; closed: boolean }

export interface Holder {
  personId: string;
  nameAr: string | null;
  nameEn: string | null;
  householdId: string;
  householdRefCode: string | null;
  status: WakalahStatus | null;
  scopes: WakalahScope[];
  validUntil: string | null;
  wakalahs: Array<{ id: string; scopes: WakalahScope[]; validFrom: string; validUntil: string | null; status: WakalahStatus; revokedAt: string | null }>;
  held: Balance[];
}

export interface JournalMemo { receivedOn?: string; note?: string; asOf?: string; reason?: string; method?: string; reference?: string }

export interface JournalEntry {
  entryId: string;
  journalId: string;
  kind: JournalKind;
  createdAt: string;
  account: 'held' | 'payout_due';
  currency: CurrencyCode;
  amount: string;
  heldBalance: string;
  payoutDueBalance: string;
  eventId: string | null;
  donorRef: string | null;
  sourceRef: string | null;
  scope: WakalahScope | null;
  memo: JournalMemo | null;
}

export interface Counters {
  activeWakalahs: number;
  expiringIn30Days: number;
  missingNeeded: number;
  held: Array<{ currency: CurrencyCode; amount: string }>;
  heldUsdApprox: string | null;
  computedAt: string;
}

export const EXPIRING_DAYS = 30;
const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Today in a time zone as YYYY-MM-DD (the country's day). */
export const todayIn = (timeZone: string, now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** A stored instant as a calendar day in the country's zone ("01 Sep 2026"), Latin digits in Arabic. */
export const dayIn = (iso: string, timeZone: string, lang: Lang): string =>
  dateText(new Date(iso), lang, timeZone);

// ---- the holders table: status chip, valid until, held balance

export type StatusKey = 'active' | 'expiresSoon' | 'missing' | 'revoked' | 'expired' | 'future';

/**
 * The status chip of a holder row (mockup: Active, Expires soon, Missing – zakat blocked, Revoked). `today` is the
 * country's day. An active wakalah ending within 30 days is "expires soon"; no wakalah at all is "missing".
 */
export function holderStatus(h: Pick<Holder, 'status' | 'validUntil'>, today: string): { key: StatusKey; tone: Tone } {
  switch (h.status) {
    case null: return { key: 'missing', tone: 'danger' };
    case 'revoked': return { key: 'revoked', tone: 'neutral' };
    case 'expired': return { key: 'expired', tone: 'neutral' };
    case 'future': return { key: 'future', tone: 'info' };
    case 'active':
      return h.validUntil !== null && daysBetween(today, h.validUntil) <= EXPIRING_DAYS
        ? { key: 'expiresSoon', tone: 'warn' }
        : { key: 'active', tone: 'solid' };
  }
}

/** When the person's wakalah was last revoked (a revoked holder's row shows "Revoked <date>"), or null. */
export const lastRevokedAt = (h: Pick<Holder, 'wakalahs'>): string | null =>
  h.wakalahs.map((w) => w.revokedAt).filter((v): v is string => v !== null).sort().at(-1) ?? null;

/** The amount of a Money-like string in the currency's own decimals, grouped ("1,200.00"). */
export function amountText(amount: string, currency: CurrencyCode): string {
  return Money.parse(amount, currency).toString().replace(/^(-?)(\d+)/, (_m, sign: string, int: string) => `${sign}${new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(int))}`);
}

/** Held balances that are above zero. */
export const openBalances = (held: Balance[]): Balance[] => held.filter((b) => Money.parse(b.held, b.currency).isPositive());
export const dueBalances = (held: Balance[]): Balance[] => held.filter((b) => Money.parse(b.payoutDue, b.currency).isPositive());
/** Every held account is closed (the wakalah was revoked and the balance paid out). */
export const allClosed = (held: Balance[]): boolean => held.length > 0 && held.every((b) => b.closed);

/** A wakalah other than `exceptId` that stays in force or starts later: not revoked, no end or an end today or later (R24). */
export const otherLiveWakalahs = (h: Holder, exceptId: string, today: string): boolean =>
  h.wakalahs.some((w) => w.id !== exceptId && w.status !== 'revoked' && (w.validUntil === null || w.validUntil >= today));

// ---- the person ledger rows

export interface LedgerRow {
  id: string;
  /** The day shown: the receipt or as-of date when the entry carries one, else the day it was posted. */
  date: string;
  entryKind: JournalKind;
  account: 'held' | 'payout_due';
  /** Extra lines under the entry name: donor code, source, reason, method, reference, note. */
  notes: Array<{ key: string; vars: Record<string, string> }>;
  scope: WakalahScope | null;
  received: { amount: string; currency: CurrencyCode } | null;
  spent: { amount: string; currency: CurrencyCode } | null;
  /** The balance of the account after the entry: held, or payout due for a payout-due entry. */
  balance: { amount: string; currency: CurrencyCode };
  /** The payout-due balance after the entry, when above zero on a held entry. */
  due: { amount: string; currency: CurrencyCode } | null;
}

/** Journal entries (oldest first, as the API sends them) as the table's rows: money in under Received, money out under Spent. */
export function ledgerRows(entries: JournalEntry[], timeZone: string, lang: Lang): LedgerRow[] {
  return entries.map((e) => {
    const m = e.memo ?? {};
    const amt = Money.parse(e.amount, e.currency);
    const abs = amt.minor < 0n ? amt.negate() : amt;
    const notes: LedgerRow['notes'] = [];
    const add = (key: string, vars: Record<string, string>) => notes.push({ key, vars });
    if (e.donorRef) add('ledger.note.donor', { ref: e.donorRef });
    if (e.sourceRef) add('ledger.note.source', { ref: e.sourceRef });
    if (m.method) add('ledger.note.method', { method: m.method });
    if (m.reference) add('ledger.note.reference', { ref: m.reference });
    if (m.reason) add('ledger.note.reason', { reason: m.reason });
    if (m.note) add('ledger.note.note', { note: m.note });
    const day = m.receivedOn ?? m.asOf;
    const due = e.account === 'held' && Money.parse(e.payoutDueBalance, e.currency).isPositive() ? { amount: e.payoutDueBalance, currency: e.currency } : null;
    return {
      id: e.entryId,
      date: day ? formatDay(day, lang) : dayIn(e.createdAt, timeZone, lang),
      entryKind: e.kind,
      account: e.account,
      notes,
      scope: e.scope,
      received: amt.isPositive() ? { amount: abs.toString(), currency: e.currency } : null,
      spent: amt.minor < 0n ? { amount: abs.toString(), currency: e.currency } : null,
      balance: { amount: e.account === 'held' ? e.heldBalance : e.payoutDueBalance, currency: e.currency },
      due,
    };
  });
}

// ---- forms

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const trimmed = (s: string) => s.trim();

/** One field problem: an i18n key under `ledger.err.field` or a shared `assistance.err` text. */
export type FieldErrors<K extends string> = Partial<Record<K, Text>>;
const req: Text = { key: 'assistance.err.required', vars: {} };

/** Amount problems with the currency's own digits, as the Log assistance form words them. */
export function amountProblem(raw: string, currency: CurrencyCode): Text | null {
  const amount = normalizeDigits(raw.trim());
  if (!amount) return req;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!m) return { key: 'assistance.err.amountInvalid', vars: {} };
  const digits = CURRENCY_DIGITS[currency];
  if ((m[2]?.length ?? 0) > digits) return { key: 'assistance.err.amountDecimals', vars: { currency, digits: String(digits) } };
  if (!Money.parse(amount, currency).isPositive()) return { key: 'assistance.err.amountPositive', vars: {} };
  if (Money.parse(amount, currency).minor > MAX_AMOUNT_MINOR) return { key: 'assistance.err.amountTooLarge', vars: {} };
  return null;
}
const moneyOf = (raw: string, currency: CurrencyCode) => ({ amount: normalizeDigits(raw.trim()), currency });

const dayProblem = (day: string, today: string): Text | null => {
  if (!day) return req;
  if (!isDay(day)) return { key: 'ledger.err.field.date', vars: {} };
  if (day > today) return { key: 'ledger.err.futureDate', vars: {} };
  return null;
};

/** The donor reference the API accepts (ReceiptSchema): letters, a dash, digits. Never a name. */
export const DONOR_REF = /^[A-Z]{1,4}-\d{1,8}$/;

export interface ReceiptForm { amount: string; currency: CurrencyCode; donorRef: string; receivedOn: string; scope: WakalahScope | ''; note: string }
export function validateReceipt(f: ReceiptForm, today: string): FieldErrors<'amount' | 'donorRef' | 'receivedOn' | 'scope'> {
  const e: FieldErrors<'amount' | 'donorRef' | 'receivedOn' | 'scope'> = {};
  const a = amountProblem(f.amount, f.currency);
  if (a) e.amount = a;
  const ref = f.donorRef.trim().toUpperCase();
  if (!ref) e.donorRef = req;
  else if (!DONOR_REF.test(ref)) e.donorRef = { key: 'ledger.err.field.donorRef', vars: {} };
  const d = dayProblem(f.receivedOn, today);
  if (d) e.receivedOn = d;
  if (!f.scope) e.scope = req;
  return e;
}
export const receiptPayload = (personId: string, f: ReceiptForm) => ({
  personId, money: moneyOf(f.amount, f.currency), donorRef: f.donorRef.trim().toUpperCase(), receivedOn: f.receivedOn, scope: f.scope,
  ...(trimmed(f.note) ? { note: trimmed(f.note) } : {}),
});

export interface OpeningForm { amount: string; currency: CurrencyCode; sourceRef: string; asOf: string }
export function validateOpening(f: OpeningForm, today: string): FieldErrors<'amount' | 'sourceRef' | 'asOf'> {
  const e: FieldErrors<'amount' | 'sourceRef' | 'asOf'> = {};
  const a = amountProblem(f.amount, f.currency);
  if (a) e.amount = a;
  if (!trimmed(f.sourceRef)) e.sourceRef = req;
  else if (trimmed(f.sourceRef).length > 100) e.sourceRef = { key: 'assistance.err.invalid', vars: {} };
  const d = dayProblem(f.asOf, today);
  if (d) e.asOf = d;
  return e;
}
export const openingPayload = (personId: string, f: OpeningForm) => ({
  personId, money: moneyOf(f.amount, f.currency), sourceRef: trimmed(f.sourceRef), asOf: f.asOf,
});

export interface ConvertFormState { amount: string; from: CurrencyCode; to: CurrencyCode; reason: string }
export function validateConvert(f: ConvertFormState): FieldErrors<'amount' | 'to' | 'reason'> {
  const e: FieldErrors<'amount' | 'to' | 'reason'> = {};
  const a = amountProblem(f.amount, f.from);
  if (a) e.amount = a;
  if (f.to === f.from) e.to = { key: 'ledger.err.sameCurrency', vars: {} };
  if (!trimmed(f.reason)) e.reason = req;
  return e;
}
export const convertPayload = (personId: string, f: ConvertFormState) => ({
  personId, from: moneyOf(f.amount, f.from), toCurrency: f.to, reason: trimmed(f.reason),
});

export interface SpendForm {
  programId: string; type: AssistanceType | ''; typeOther: string; method: AssistanceMethod | ''; item: string; quantity: string;
  amount: string; currency: CurrencyCode; eventDate: string; reference: string; notes: string; duplicateReason: string;
}
type SpendField = 'programId' | 'type' | 'typeOther' | 'method' | 'item' | 'quantity' | 'amount' | 'eventDate';
export function validateSpend(f: SpendForm, today: string): FieldErrors<SpendField> {
  const e: FieldErrors<SpendField> = {};
  if (!f.programId) e.programId = req;
  if (!f.type) e.type = req;
  if (f.type === 'other' && !trimmed(f.typeOther)) e.typeOther = req;
  if (!f.method) e.method = req;
  if (f.method === 'in_kind') {
    if (!trimmed(f.item)) e.item = req;
    if (!f.quantity.trim()) e.quantity = req;
    else if (!/^[1-9]\d*$/.test(normalizeDigits(f.quantity.trim()))) e.quantity = { key: 'assistance.err.quantity', vars: {} };
  }
  const a = amountProblem(f.amount, f.currency);
  if (a) e.amount = a;
  const d = dayProblem(f.eventDate, today);
  if (d) e.eventDate = d;
  return e;
}
/** POST /api/assistance-events for a held-trust spend: zakat from the person's held balance, received by the person herself. */
export function spendPayload(personId: string, f: SpendForm): Record<string, unknown> {
  const p: Record<string, unknown> = {
    personId, collectedByPersonId: personId, programId: f.programId, type: f.type, method: f.method,
    money: moneyOf(f.amount, f.currency), fund: 'zakat', fundingSource: 'held_trust', eventDate: f.eventDate,
  };
  if (f.type === 'other') p.typeOther = trimmed(f.typeOther);
  if (f.method === 'in_kind') {
    p.item = trimmed(f.item);
    p.quantity = Number(normalizeDigits(f.quantity.trim()));
  }
  if (trimmed(f.reference)) p.reference = trimmed(f.reference);
  if (trimmed(f.notes)) p.notes = trimmed(f.notes);
  if (trimmed(f.duplicateReason)) p.duplicateReason = trimmed(f.duplicateReason);
  return p;
}

export interface PayoutForm { method: PayoutMethod; reference: string; reason: string }
export function validatePayout(f: PayoutForm): FieldErrors<'reason'> {
  return trimmed(f.reason) ? {} : { reason: req };
}
export const revokePayload = (wakalahId: string, f: PayoutForm) => ({
  wakalahId, reason: trimmed(f.reason), method: f.method, ...(trimmed(f.reference) ? { reference: trimmed(f.reference) } : {}),
});
export const payoutDuePayload = (personId: string, currency: CurrencyCode, f: PayoutForm) => ({
  personId, currency, reason: trimmed(f.reason), method: f.method, ...(trimmed(f.reference) ? { reference: trimmed(f.reference) } : {}),
});

/** The currencies a form offers: the country's own, USD, and any currency the person already holds. */
export function currencyChoices(local: CurrencyCode, held: Balance[]): CurrencyCode[] {
  const set = new Set<CurrencyCode>([local, 'USD', ...held.map((b) => b.currency)]);
  return CURRENCY_CODES.filter((c) => set.has(c));
}

export { PAYOUT_METHODS, WAKALAH_SCOPES };

// ---- refusal texts

/** Which screen action failed, for the codes whose words depend on it. */
export type LedgerAction = 'receipt' | 'opening' | 'convert' | 'spend' | 'revoke' | 'payout' | 'load';

/** Refusal codes of the ledger writes, each with its own key under `ledger.err.`. */
const CODES: Record<string, string> = {
  future_date: 'futureDate',
  same_currency: 'sameCurrency',
  no_rate: 'noRate',
  conversion_too_small: 'conversionTooSmall',
  insufficient_balance: 'insufficientBalance',
  account_closed: 'accountClosed',
  nothing_due: 'nothingDue',
  wakalah_not_found: 'wakalahNotFound',
  wakalah_revoked: 'wakalahRevoked',
  held_balance: 'heldBalance',
  person_not_found: 'personNotFound',
  idempotency_key_reused: 'keyReused',
  idempotency_key_required: 'keyRequired',
  not_eligible: 'notEligible',
  wakalah_scope: 'wakalahScope',
  not_enrolled: 'notEnrolled',
  program_country: 'programCountry',
  person_household: 'personHousehold',
  forbidden_fund: 'forbiddenFund',
  possible_duplicate: 'duplicate',
  held_handovers_waiting: 'heldHandoversWaiting',
};

/**
 * The text for a failed ledger call, in the user's language, from the API's stable `error` code and its structured
 * fields; never the API's English message and never a raw code. `t` translates a wakalah scope name for no_wakalah.
 * `ctx` carries what only the screen knows: the currencies of a conversion, and the date of a spend.
 */
export function ledgerErrorText(
  e: unknown, action: LedgerAction, lang: Lang, t: (key: string) => string, ctx: { from?: string; to?: string; date?: string } = {},
): Text {
  if (!(e instanceof ApiError)) return { key: 'ledger.err.network', vars: { action } };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as { error?: unknown; issues?: Array<{ code?: string }>; currency?: unknown; revokedAt?: unknown; count?: unknown; params?: { count?: unknown }; previous?: { eventDate?: string; amount?: string; currency?: CurrencyCode } };
  const code = typeof b.error === 'string' ? b.error : '';
  if (code === 'validation_failed') {
    if ((b.issues?.[0] as { message?: string } | undefined)?.message?.startsWith('amount_too_large')) return { key: 'assistance.err.amountTooLarge', vars: {} };
    return b.issues?.[0]?.code === 'invalid_cursor' ? { key: 'ledger.err.invalidCursor', vars: {} } : { key: 'ledger.err.validation', vars: {} };
  }
  if (code === 'no_wakalah') {
    if (action === 'spend') return { key: 'ledger.err.spendNoWakalah', vars: { date: ctx.date ? formatDay(ctx.date, lang) : '' } };
    const r = noWakalahText(e, lang, t);
    if (r) return r;
  }
  const key = CODES[code];
  if (key) {
    const day = (v: unknown) => (typeof v === 'string' ? formatDay(v, lang) : '');
    return {
      key: `ledger.err.${key}`,
      vars: {
        action, from: ctx.from ?? '', to: ctx.to ?? '', currency: typeof b.currency === 'string' ? b.currency : '',
        date: day(b.revokedAt),
        previousDate: day(b.previous?.eventDate),
        // held_handovers_waiting: how many handovers still wait for a decision in Needs review
        count: String(b.params?.count ?? b.count ?? ''),
      },
    };
  }
  if (e.status === 403) return { key: 'ledger.err.forbidden', vars: { need: action === 'revoke' || action === 'payout' ? 'payout' : action === 'load' ? 'read' : 'record' } };
  if (e.status === 404) return { key: 'ledger.err.personNotFound', vars: {} };
  return { key: action === 'load' ? 'ledger.err.load' : 'ledger.err.unknown', vars: {} };
}

/** The user's countries where a ledger permission is held (the screens' workspace choice). */
export const ledgerCountries = <C extends { permissions: string[] }>(countries: C[] | undefined): C[] =>
  (countries ?? []).filter((c) => c.permissions.includes('ledger_record_spend') || c.permissions.includes('ledger_payout_revoke'));

/** A person's name in the user's language, falling back to the other one. */
export const holderName = (h: { nameAr: string | null; nameEn: string | null }, lang: Lang): string =>
  (lang === 'ar' ? h.nameAr || h.nameEn : h.nameEn || h.nameAr) ?? '';

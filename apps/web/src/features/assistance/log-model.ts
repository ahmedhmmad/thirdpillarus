import {
  CURRENCY_DIGITS, LogAssistanceSchema, MAX_AMOUNT_MINOR, MAX_QUANTITY, Money, normalizeDigits, toUsdMinor,
  type AssistanceMethod, type AssistanceType, type CurrencyCode, type Fund, type LogAssistanceInput,
} from '@bms/shared';
import { ApiError } from '../../api/client';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';

/** The form as typed. '' means not chosen yet. Amounts and quantities are text (Arabic digits allowed). */
export interface LogForm {
  personId: string;
  collectedByPersonId: string;
  programId: string;
  type: AssistanceType | '';
  typeOther: string;
  method: AssistanceMethod | '';
  item: string;
  quantity: string;
  amount: string;
  currency: CurrencyCode;
  fund: Fund;
  eventDate: string;
  reference: string;
  notes: string;
  proofDocumentId?: string;
  duplicateReason?: string;
}

/** GET /api/assistance-events/check */
export interface CheckView {
  zakat: 'ok' | 'not_eligible' | 'no_wakalah' | 'wakalah_scope';
  rate: { usdPerUnit: string; stale: boolean } | null;
  duplicate: { id: string; eventDate: string; amount: string; currency: CurrencyCode; programId: string; type: AssistanceType } | null;
  blocking: string[];
}

export interface Text { key: string; vars: Record<string, string> }
export type FormErrors = Partial<Record<'type' | 'typeOther' | 'method' | 'item' | 'quantity' | 'amount' | 'eventDate' | 'programId' | 'personId' | 'collectedByPersonId', Text>>;

/** A new form: sadaqah until the person is checked eligible for zakat, today's date in the country. */
export const emptyForm = (currency: CurrencyCode, today: string): LogForm => ({
  personId: '', collectedByPersonId: '', programId: '', type: '', typeOther: '', method: '', item: '', quantity: '', amount: '',
  currency, fund: 'sadaqah', eventDate: today, reference: '', notes: '',
});

/** Today in a time zone, as YYYY-MM-DD. */
export const todayIn = (timeZone: string, now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** One Idempotency-Key per open form: made when the form opens and after "Save & log another", never on a retry. */
export const newIdempotencyKey = (): string => crypto.randomUUID();

const trimmed = (s: string | undefined) => (s ?? '').trim();

/** The request body. Digits are normalized (Arabic-Indic, the Arabic decimal separator); optional fields only when they apply. */
export function toPayload(f: LogForm): LogAssistanceInput {
  const p: Record<string, unknown> = {
    personId: f.personId, collectedByPersonId: f.collectedByPersonId, programId: f.programId, type: f.type, method: f.method,
    money: { amount: normalizeDigits(f.amount.trim()), currency: f.currency }, fund: f.fund, fundingSource: 'pool', eventDate: f.eventDate,
  };
  if (f.type === 'other' && trimmed(f.typeOther)) p.typeOther = trimmed(f.typeOther);
  if (f.method === 'in_kind') {
    if (trimmed(f.item)) p.item = trimmed(f.item);
    const q = normalizeDigits(f.quantity.trim());
    if (q) p.quantity = /^\d+$/.test(q) ? Number(q) : Number.NaN;
  }
  if (trimmed(f.reference)) p.reference = trimmed(f.reference);
  if (trimmed(f.notes)) p.notes = trimmed(f.notes);
  if (f.proofDocumentId) p.proofDocumentId = f.proofDocumentId;
  if (trimmed(f.duplicateReason)) p.duplicateReason = trimmed(f.duplicateReason);
  return p as unknown as LogAssistanceInput;
}

/** The mockup's required fields, in form order (the "Fill in the required fields" line names them). */
const REQUIRED = ['type', 'typeOther', 'eventDate', 'amount', 'method', 'item', 'quantity'] as const;
export type RequiredField = (typeof REQUIRED)[number];

export function missingRequired(f: LogForm): RequiredField[] {
  const empty: Record<RequiredField, boolean> = {
    type: !f.type,
    typeOther: f.type === 'other' && !trimmed(f.typeOther),
    eventDate: !f.eventDate,
    amount: !f.amount.trim(),
    method: !f.method,
    item: f.method === 'in_kind' && !trimmed(f.item),
    quantity: f.method === 'in_kind' && !f.quantity.trim(),
  };
  return REQUIRED.filter((k) => empty[k]);
}

const req: Text = { key: 'assistance.err.required', vars: {} };

/** Field problems as i18n keys (with values), from the same shared schema the API uses. Empty when the form can be sent. */
export function validateForm(f: LogForm): FormErrors {
  const errors: FormErrors = {};
  for (const k of missingRequired(f)) errors[k] = req;
  if (!f.personId) errors.personId = req;
  if (!f.collectedByPersonId) errors.collectedByPersonId = req;
  if (!f.programId) errors.programId = req;
  if (!errors.amount) {
    const amount = normalizeDigits(f.amount.trim());
    const m = /^(\d+)(?:\.(\d+))?$/.exec(amount);
    const digits = CURRENCY_DIGITS[f.currency];
    if (!m) errors.amount = { key: 'assistance.err.amountInvalid', vars: {} };
    else if ((m[2]?.length ?? 0) > digits) errors.amount = { key: 'assistance.err.amountDecimals', vars: { currency: f.currency, digits: String(digits) } };
    else if (!Money.parse(amount, f.currency).isPositive()) errors.amount = { key: 'assistance.err.amountPositive', vars: {} };
    else if (Money.parse(amount, f.currency).minor > MAX_AMOUNT_MINOR) errors.amount = { key: 'assistance.err.amountTooLarge', vars: {} };
  }
  if (!errors.quantity && f.method === 'in_kind') {
    const q = normalizeDigits(f.quantity.trim());
    if (!/^[1-9]\d*$/.test(q)) errors.quantity = { key: 'assistance.err.quantity', vars: {} };
    else if (Number(q) > MAX_QUANTITY) errors.quantity = { key: 'assistance.err.quantityTooLarge', vars: {} };
  }
  if (Object.keys(errors).length > 0) return errors;
  // Anything else the shared schema refuses (text lengths): a general field text on the first field it names.
  const r = LogAssistanceSchema.safeParse(toPayload(f));
  if (!r.success) {
    for (const i of r.error.issues) {
      const k = (i.path[0] === 'money' ? 'amount' : String(i.path[0])) as keyof FormErrors;
      if (!errors[k]) errors[k] = { key: 'assistance.err.invalid', vars: {} };
    }
  }
  return errors;
}

/** The Fund source select's Zakat option: off, with the mockup's note, when the person the aid is for is not eligible. */
export function zakatOptionState(check: CheckView | undefined): { disabled: boolean; note: string | null } {
  if (check?.zakat === 'not_eligible') return { disabled: true, note: 'assistance.zakat.notEligible' };
  return { disabled: false, note: null };
}

/** The USD value of an amount at a confirmed rate (half to even, cents), or null while the amount is not valid. */
export function usdEquivalent(amount: string, currency: CurrencyCode, usdPerUnit: string): string | null {
  try {
    const m = Money.parse(normalizeDigits(amount.trim()), currency);
    return Money.fromMinor(toUsdMinor(m, usdPerUnit), 'USD').toString();
  } catch {
    return null;
  }
}

/** The local-currency value of a USD amount at a confirmed rate (half to even), e.g. "500.00"; null while the amount is not valid. */
export function localEquivalent(amount: string, local: CurrencyCode, usdPerUnit: string): string | null {
  try {
    const usd = Money.parse(normalizeDigits(amount.trim()), 'USD');
    const [i = '0', fr = ''] = usdPerUnit.split('.');
    const rate = BigInt(i + fr.padEnd(10, '0').slice(0, 10)); // 1e-10 USD per local unit
    if (rate <= 0n || usd.minor < 0n) return null;
    // local minor = cents / 100 / rate * 10^digits, with rate in 1e-10 units
    const num = usd.minor * 10n ** BigInt(CURRENCY_DIGITS[local] + 10);
    const den = 100n * rate;
    let q = num / den;
    const r2 = (num % den) * 2n;
    if (r2 > den || (r2 === den && q % 2n === 1n)) q += 1n;
    return Money.fromMinor(q, local).toString();
  } catch {
    return null;
  }
}

/** Local units per 1 USD, to 2 decimals (half up), for the rate note: 0.2702702703 USD per ILS is "3.70". */
export function perUsd(usdPerUnit: string): string {
  const [i = '0', f = ''] = usdPerUnit.split('.');
  const r = BigInt(i + f.padEnd(10, '0').slice(0, 10)); // the rate in 1e-10 units
  if (r === 0n) return '0.00';
  const scaled = (10n ** 13n) / r; // per-USD in 1e-3 units
  const cents = (scaled + 5n) / 10n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/** Refusal codes of POST /api/assistance-events and the upload, each with its own text (assistance.err.<key>). */
const CODES: Record<string, string> = {
  future_date: 'futureDate',
  person_household: 'personHousehold',
  program_country: 'programCountry',
  not_enrolled: 'notEnrolled',
  not_eligible: 'notEligible',
  no_wakalah: 'noWakalah',
  wakalah_scope: 'wakalahScope',
  proof_document: 'proofDocument',
  possible_duplicate: 'duplicateGeneric',
  insufficient_balance: 'insufficientBalance',
  account_closed: 'accountClosed',
  forbidden_fund: 'forbiddenFund',
  person_not_found: 'personNotFound',
  idempotency_key_reused: 'keyReused',
  idempotency_key_required: 'keyRequired',
  upload_failed: 'uploadFailed',
  no_proof_document_type: 'noProofType',
  validation_failed: 'validation',
};

/**
 * The text for a failed save, in the user's language, from the API's stable `error` code and structured fields; never the
 * API's English message. A request that never reached the server (fetch threw) says to press Save again: the same key is
 * reused, so it cannot save twice.
 */
export function logErrorText(e: unknown, lang: Lang): Text {
  if (!(e instanceof ApiError)) return { key: 'assistance.err.network', vars: {} };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as { error?: unknown; previous?: CheckView['duplicate']; issues?: Array<{ message?: string }>; params?: { count?: unknown; countryName?: unknown; currency?: unknown } };
  const code = typeof b.error === 'string' ? b.error : '';
  if (code === 'possible_duplicate' && b.previous) {
    return {
      key: 'assistance.err.duplicate',
      vars: { date: formatDay(b.previous.eventDate, lang), amount: formatMoney(Money.parse(b.previous.amount, b.previous.currency), lang) },
    };
  }
  if (code === 'validation_failed') {
    const m = b.issues?.[0]?.message ?? '';
    if (m.startsWith('amount_too_large')) return { key: 'assistance.err.amountTooLarge', vars: {} };
    if (m.startsWith('quantity_too_large')) return { key: 'assistance.err.quantityTooLarge', vars: {} };
  }
  // the money is still in the balance, but handovers waiting for a decision already gave it to the family: the ledger page's own text
  if (code === 'held_handovers_waiting') return { key: 'ledger.err.heldHandoversWaiting', vars: { action: 'spend', count: String(b.params?.count ?? '') } };
  if (code === 'usd_not_allowed') return { key: 'errors.usd_not_allowed', vars: { countryName: String(b.params?.countryName ?? ''), currency: String(b.params?.currency ?? '') } };
  if (CODES[code]) return { key: `assistance.err.${CODES[code]}`, vars: { date: '', amount: '' } };
  if (e.status === 404) return { key: 'assistance.err.personNotFound', vars: {} };
  if (e.status === 403) return { key: 'assistance.err.forbidden', vars: {} };
  return { key: 'assistance.err.unknown', vars: {} };
}

// ---- From a distribution (Log assistance's third mode) ----

/** GET /api/households/:id/distributions, one row: a distribution the household is a recipient of, with its recipient row and aid items. */
export interface HouseholdDistribution {
  id: string;
  refCode: string;
  title: string;
  status: string;
  date: string;
  lateUntil: string | null;
  programId: string;
  programNameAr: string;
  programNameEn: string;
  currency: CurrencyCode;
  unit: string;
  fundRule: 'zakat_and_sadaqah' | 'zakat_only' | 'sadaqah_only' | string;
  recipient: { id: string; personId: string | null; status: string };
  items: Array<{ id: string; kind: string; money: { amount: string; currency: CurrencyCode }; item: string | null; quantity: number | null }>;
}

/**
 * The distributions this person's aid can be recorded against today: scheduled, the household still waiting (not collected, denied or
 * marked absent), today between the distribution date and its late-collection date, and, for a per-person distribution, the aid is
 * for this person. The server decides again (not_started, distribution_closed, already_collected ...).
 */
export function distributionChoices(person: { id: string }, distributions: readonly HouseholdDistribution[], today: string): HouseholdDistribution[] {
  return distributions.filter((d) =>
    d.status === 'scheduled' && d.recipient.status === 'waiting'
    && d.date <= today && today <= (d.lateUntil ?? d.date)
    && (d.recipient.personId === null || d.recipient.personId === person.id));
}

/** The body of POST /api/distributions/:id/collections for a manual entry: `id` is the caller's key (one per open form), the identity was confirmed on screen. */
export function toCollectionBody(v: { id: string; recipientId: string; collectedByPersonId: string; now?: Date }) {
  return {
    id: v.id, recipientId: v.recipientId, method: 'manual' as const, mode: 'online' as const, deviceTime: (v.now ?? new Date()).toISOString(),
    collectedByPersonId: v.collectedByPersonId, identityChecked: true as const,
  };
}

import {
  AID_KINDS, Money, normalizeDigits,
  type AidKind, type CreateDistributionInput, type CurrencyCode, type FundRule, type RecipientUnit, type UpdateDistributionInput,
} from '@bms/shared';

/** The form as typed. '' means not chosen yet. Amounts are text (Arabic digits allowed). */
export interface DistributionForm {
  programId: string;
  title: string;
  /** Once the user types a title, the suggested one stops following the program and date. */
  titleTouched: boolean;
  kinds: AidKind[];
  amounts: Partial<Record<AidKind, string>>;
  /** The description of "Other aid". */
  otherAid: string;
  status: 'pending' | 'scheduled' | 'cancelled';
  date: string;
  startTime: string;
  endTime: string;
  lateUntil: string;
  fundRule: FundRule;
  /** "Pay from each family's held zakat" (a mockup gap): only with Zakat only. */
  heldTrust: boolean;
  /** Held-trust only: the staff who may record collections. */
  staffIds: string[];
  unit: RecipientUnit;
  currency: CurrencyCode;
  locationId: string;
  disclaimerEn: string;
  disclaimerAr: string;
}

export const EMPTY_FORM = (currency: CurrencyCode): DistributionForm => ({
  programId: '', title: '', titleTouched: false, kinds: ['cash'], amounts: {}, otherAid: '', status: 'pending', date: '', startTime: '', endTime: '', lateUntil: '',
  fundRule: 'zakat_and_sadaqah', heldTrust: false, staffIds: [], unit: 'household', currency, locationId: '', disclaimerEn: '', disclaimerAr: '',
});

/** One Idempotency-Key per create attempt: made when the form opens, kept on a retry, new after a success. */
export const newIdempotencyKey = (): string => crypto.randomUUID();

const KIND_ORDER = new Map<AidKind, number>(AID_KINDS.map((k, i) => [k, i]));
export const sortKinds = (kinds: readonly AidKind[]): AidKind[] => [...kinds].sort((a, b) => (KIND_ORDER.get(a) ?? 0) - (KIND_ORDER.get(b) ?? 0));

const amountOf = (f: DistributionForm, k: AidKind): string => normalizeDigits((f.amounts[k] ?? '').trim());

/** The item rows: one per selected kind, in mockup order, amounts in Latin digits. */
function items(f: DistributionForm): CreateDistributionInput['items'] {
  return sortKinds(f.kinds).map((kind) => ({
    kind, money: { amount: amountOf(f, kind), currency: f.currency },
    ...(kind === 'other_aid' && f.otherAid.trim() ? { item: f.otherAid.trim() } : {}),
  })) as CreateDistributionInput['items'];
}

/** POST /api/distributions. Optional fields are left out when empty (PATCH cannot clear them, so create sends them only when set). */
export function toCreatePayload(f: DistributionForm): CreateDistributionInput {
  return {
    programId: f.programId, title: f.title.trim(), status: f.status === 'scheduled' ? 'scheduled' : 'pending', date: f.date,
    ...(f.startTime ? { startTime: f.startTime } : {}), ...(f.endTime ? { endTime: f.endTime } : {}), ...(f.lateUntil ? { lateUntil: f.lateUntil } : {}),
    locationId: f.locationId, fundRule: f.fundRule, fundingSource: f.fundRule === 'zakat_only' && f.heldTrust ? 'held_trust' : 'pool',
    unit: f.unit, currency: f.currency, items: items(f), disclaimerEn: f.disclaimerEn.trim(), disclaimerAr: f.disclaimerAr.trim(),
    ...(f.fundRule === 'zakat_only' && f.heldTrust ? { staffIds: f.staffIds } : {}),
  };
}

/** PATCH /api/distributions/:id. Items go only while the distribution is pending with no families (the API refuses otherwise). */
export function toUpdatePayload(f: DistributionForm, withItems: boolean): UpdateDistributionInput {
  return {
    title: f.title.trim(), status: f.status, date: f.date,
    ...(f.startTime ? { startTime: f.startTime } : {}), ...(f.endTime ? { endTime: f.endTime } : {}), ...(f.lateUntil ? { lateUntil: f.lateUntil } : {}),
    locationId: f.locationId, disclaimerEn: f.disclaimerEn.trim(), disclaimerAr: f.disclaimerAr.trim(),
    ...(withItems ? { items: items(f) } : {}),
    ...(f.fundRule === 'zakat_only' && f.heldTrust ? { staffIds: f.staffIds } : {}),
  };
}

/** The i18n key of the note under Fund source (the mockup's, worded for families or for people). */
export const fundNote = (rule: FundRule, unit: RecipientUnit): string => `distributions.fundNote.${rule}.${unit}`;

/**
 * What a candidate shows next to the fund rule. `blocked`: Zakat only and the record says not eligible (Add disabled).
 * `unconfirmed`: Zakat only and the zakat status is not on record as eligible (Add disabled; the API decides at add time too).
 * `sadaqah`: Zakat & Sadaqah and not eligible, so paid from Sadaqah. The client never derives "eligible"; it reads the status.
 */
export type FundBadge = 'blocked' | 'unconfirmed' | 'sadaqah' | null;
export function rowFundBadge(row: { zakat: string | null }, rule: FundRule): FundBadge {
  const notEligible = row.zakat?.startsWith('not_eligible') ?? false;
  if (rule === 'zakat_only') return notEligible ? 'blocked' : row.zakat === 'eligible' ? null : 'unconfirmed';
  if (rule === 'zakat_and_sadaqah' && notEligible) return 'sadaqah';
  return null;
}

export interface Text { key: string; vars: Record<string, string> }

const validAmount = (s: string, currency: CurrencyCode): boolean => {
  try {
    return Money.parse(s, currency).isPositive();
  } catch {
    return false;
  }
};

/** Why Create or Save is blocked (the mockup's order), or null. `families` is how many are in the list; `ineligible` how many the fund rule does not allow. */
export function blockReason(f: DistributionForm, families: number, ineligible = 0): Text | null {
  if (!f.programId) return { key: 'noProgram', vars: {} };
  if (!f.title.trim()) return { key: 'noTitle', vars: {} };
  if (!f.date) return { key: 'noDate', vars: {} };
  if (!f.locationId) return { key: 'noLocation', vars: {} };
  for (const k of f.kinds) {
    if (!validAmount(amountOf(f, k), f.currency)) return { key: 'noAmount', vars: { kind: k } };
    if (k === 'other_aid' && !f.otherAid.trim()) return { key: 'noOtherAid', vars: {} };
  }
  if (f.lateUntil && f.lateUntil < f.date) return { key: 'lateBeforeDate', vars: {} };
  if (!f.disclaimerEn.trim() || !f.disclaimerAr.trim()) return { key: 'noDisclaimer', vars: {} };
  if (f.fundRule === 'zakat_only' && f.heldTrust && f.staffIds.length === 0) return { key: 'noStaff', vars: {} };
  if (ineligible > 0) return { key: 'ineligibleFamilies', vars: { count: String(ineligible) } };
  if (f.status === 'scheduled' && families === 0) return { key: 'noFamilies', vars: { status: f.status } };
  return null;
}

/** Sum of the items' amounts times the families, in minor units; null while an amount is not valid. */
export function totalMinor(f: DistributionForm, families: number): bigint | null {
  let sum = 0n;
  for (const k of f.kinds) {
    const a = amountOf(f, k);
    if (!validAmount(a, f.currency)) return null;
    sum += Money.parse(a, f.currency).minor;
  }
  return sum * BigInt(families);
}

/** The list's status: "live" is derived (scheduled and today inside the window), the rest as stored. */
export type ListStatus = 'live' | 'scheduled' | 'pending' | 'closed' | 'cancelled';
export const listStatus = (d: { status: string; live: boolean }): ListStatus => (d.live ? 'live' : (d.status as ListStatus));

/** "Winter food parcels – December 2026": the title suggested from the program name and the date's month (en or ar month name). */
export function suggestTitle(programName: string, date: string, lang: string): string {
  if (!programName) return '';
  const d = date ? new Date(`${date}T12:00:00Z`) : new Date();
  const month = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return `${programName} – ${month}`;
}

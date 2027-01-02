import {
  AID_KINDS, Money, distributionTitle, normalizeDigits,
  type AidKind, type CreateDistributionInput, type CurrencyCode, type FundRule, type RecipientUnit, type UpdateDistributionInput,
} from '@bms/shared';
import { threeMonths, type ProgramRow } from '../programs/program-model';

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
  /** Who works at the distribution: they can use the main phone and the supervisor PIN. For held zakat, only they record collections. */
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
    unit: f.unit, currency: f.currency, items: items(f), disclaimerEn: f.disclaimerEn.trim(), disclaimerAr: f.disclaimerAr.trim(), staffIds: f.staffIds,
  };
}

/** PATCH /api/distributions/:id. Items go only while the distribution is pending with no families (the API refuses otherwise). */
export function toUpdatePayload(f: DistributionForm, withItems: boolean): UpdateDistributionInput {
  return {
    title: f.title.trim(), status: f.status, date: f.date,
    ...(f.startTime ? { startTime: f.startTime } : {}), ...(f.endTime ? { endTime: f.endTime } : {}), ...(f.lateUntil ? { lateUntil: f.lateUntil } : {}),
    locationId: f.locationId, disclaimerEn: f.disclaimerEn.trim(), disclaimerAr: f.disclaimerAr.trim(),
    ...(withItems ? { items: items(f) } : {}), staffIds: f.staffIds,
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

/** A cash amount typed for one family, ready to send: null when it is the distribution's own, undefined when it is not an amount above zero. */
export function ownAmount(typed: string | undefined, currency: CurrencyCode): string | null | undefined {
  if (typed === undefined) return null;
  const a = normalizeDigits(typed.trim());
  return validAmount(a, currency) ? a : undefined;
}

/** The amounts to send with the families being added, by family. Only cash has them. */
export function ownAmounts(f: DistributionForm, picked: ReadonlyArray<{ id: string; own?: string | undefined }>): Record<string, string> {
  if (!f.kinds.includes('cash')) return {};
  return Object.fromEntries(picked.flatMap((p) => { const a = ownAmount(p.own, f.currency); return a ? [[p.id, a]] : []; }));
}

/** What everyone on the list gets together, in minor units; null while an amount is not valid. `own`: the cash of the families that have their own. */
export function totalMinor(f: DistributionForm, families: number, own: readonly string[] = []): bigint | null {
  let sum = 0n;
  let cash = 0n;
  for (const k of f.kinds) {
    const a = amountOf(f, k);
    if (!validAmount(a, f.currency)) return null;
    const { minor } = Money.parse(a, f.currency);
    sum += minor;
    if (k === 'cash') cash = minor;
  }
  return own.reduce((s, a) => s + Money.parse(a, f.currency).minor - cash, sum * BigInt(families));
}

/** The list's status: "live" is derived (scheduled and today inside the window), the rest as stored. */
export type ListStatus = 'live' | 'scheduled' | 'pending' | 'closed' | 'cancelled';
export const listStatus = (d: { status: string; live: boolean }): ListStatus => (d.live ? 'live' : (d.status as ListStatus));

/** "Winter food parcels – December 2026": the title suggested from the program name and the date's month (en or ar month name). */
export function suggestTitle(programName: string, date: string, lang: string): string {
  return distributionTitle(programName, date || new Date().toISOString().slice(0, 10), lang);
}

/** What Program settings say a distribution of this program usually is. */
export interface ProgramDefaults { aidKind?: AidKind; aidUnit?: RecipientUnit; amount: { amount: string; currency: CurrencyCode } | null; fundRule?: FundRule }

/**
 * The form after another program is chosen: its usual kind, amount, currency and recipient. A suggestion only: once staff have typed an
 * amount or picked other kinds of aid (`prev` is what the last program filled in), everything stays as they left it. Who the aid is for
 * stays too once staff chose it or picked families (`picked`); the usual amount is then left empty, as it is for the other recipient.
 * The fund source is the program's, unless staff had chosen another than the last program's.
 */
export function withProgram(f: DistributionForm, programId: string, next: ProgramDefaults | undefined, prev: ProgramDefaults | undefined, currencies: readonly CurrencyCode[], picked = false): DistributionForm {
  const anyFund: FundRule = 'zakat_and_sadaqah';
  const fundRule = f.fundRule === (prev?.fundRule ?? anyFund) ? next?.fundRule ?? anyFund : f.fundRule;
  const chosen = { ...f, programId, fundRule, heldTrust: fundRule === 'zakat_only' && f.heldTrust };
  const typed = Object.entries(f.amounts).some(([k, v]) => v.trim() !== '' && !(prev?.amount && k === (prev.aidKind ?? 'cash') && v === prev.amount.amount));
  const otherKinds = f.kinds.length !== 1 || f.kinds[0] !== (prev?.aidKind ?? 'cash');
  if (typed || otherKinds) return chosen;
  const keepUnit = picked || f.unit !== (prev?.aidUnit ?? 'household');
  if (!next) return { ...chosen, kinds: ['cash'], amounts: {}, unit: keepUnit ? f.unit : 'household' };
  const kind = next.aidKind ?? 'cash';
  const unit = keepUnit ? f.unit : next.aidUnit ?? 'household';
  const amount = next.amount && currencies.includes(next.amount.currency) && unit === (next.aidUnit ?? 'household') ? next.amount : null;
  return { ...chosen, kinds: [kind], amounts: amount ? { [kind]: amount.amount } : {}, currency: amount?.currency ?? f.currency, unit };
}

type ProgramAmounts = Pick<NonNullable<ProgramRow['settings']>[number], 'pay' | 'amount' | 'amountOptions' | 'frequency'>;

/** The program's amounts in `currency`: as the API gives them for the country's own currency, and the program's own ones otherwise. The same order in both. */
export function programChoices(s: ProgramAmounts | undefined, currency: CurrencyCode): string[] {
  if (!s) return [];
  if (s.pay.currency === currency) return s.pay.choices;
  const options = s.amountOptions.filter((m) => m.currency === currency).map((m) => m.amount);
  const usual = s.amount?.currency === currency ? s.amount : null;
  if (!usual) return options;
  if (options.length > 0) return options.includes(usual.amount) ? options : [usual.amount, ...options];
  return s.frequency === 'monthly_or_quarterly' ? [usual.amount, threeMonths(usual)] : [usual.amount];
}

/** Amounts of two currencies side by side: the program's choices before and after the switch. */
export interface CurrencySwitch { from: { currency: CurrencyCode; choices: readonly string[] }; to: { currency: CurrencyCode; choices: readonly string[] } }

/** One amount after the currency changes: a program amount becomes the program's amount in the other currency, anything typed is emptied. */
export function switchAmount(typed: string, { from, to }: CurrencySwitch): string {
  const a = normalizeDigits(typed.trim());
  if (!validAmount(a, from.currency) || from.choices.length !== to.choices.length) return '';
  const { minor } = Money.parse(a, from.currency);
  return to.choices[from.choices.findIndex((c) => Money.parse(c, from.currency).minor === minor)] ?? '';
}

/** The form in another currency. Only the program's kind of aid has program amounts; every other amount has to be typed again. */
export const withCurrency = (f: DistributionForm, kind: AidKind, s: CurrencySwitch): DistributionForm => ({
  ...f, currency: s.to.currency, amounts: f.amounts[kind] === undefined ? {} : { [kind]: switchAmount(f.amounts[kind], s) },
});

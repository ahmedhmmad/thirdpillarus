import {
  HOUSEHOLD_FIELDS, type AidKind, type AllProgramRules, type Condition, type LabelColour, type ProgramCategory, type ProgramCountrySettings, type RecipientUnit,
} from '@bms/shared';
import type { TFunction } from 'i18next';
import { ApiError } from '../../api/client';
import { localeFor, type Lang } from '../../i18n/format';

/** One row of GET /api/programs. The settings are optional so an answer without them still draws a page. */
export interface ProgramRow {
  id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff?: boolean; chooseChildren?: boolean; extraCashDetails?: boolean;
  category?: ProgramCategory | null; labelColour?: LabelColour; aidUnit?: RecipientUnit; aidKind?: AidKind; countryIds?: string[]; settings?: ProgramCountrySettings[];
}
export interface PartnerRef { id: string; name: string; status: string; programIds: string[] }

export const settingsIn = (p: ProgramRow, countryId: string): ProgramCountrySettings | undefined => p.settings?.find((s) => s.countryId === countryId);

/** "$150" or "EGP 7,425", as the mockup writes amounts: no ".00", kept left to right inside Arabic text. */
export function programMoney(m: { amount: string; currency: string }, lang: Lang): string {
  const [int = '0', frac = ''] = m.amount.split('.');
  const body = `${new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(int))}${/[1-9]/.test(frac) ? `.${frac}` : ''}`;
  const text = m.currency === 'USD' ? `$${body}` : `${m.currency} ${body}`;
  return lang === 'ar' ? `⁦${text}⁩` : text;
}

/** "$250 a month", "EGP 2,000 per family", or "Set per distribution". */
export function amountText(t: TFunction, s: ProgramCountrySettings, unit: RecipientUnit | undefined, lang: Lang): string {
  return s.amount ? t(`programs.amount.${s.frequency}.${unit ?? 'household'}`, { amount: programMoney(s.amount, lang) }) : t('programs.perDistribution');
}

export const monthName = (month: number, lang: Lang): string =>
  new Intl.DateTimeFormat(localeFor(lang), { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, month - 1, 15)));

/** "January–December", or a dash when the program has no months of its own. */
export const runsText = (s: ProgramCountrySettings, lang: Lang): string =>
  (s.startMonth === null || s.endMonth === null ? '—' : `${monthName(s.startMonth, lang)}–${monthName(s.endMonth, lang)}`);

export interface RuleNames { tag: (key: string) => string; program: (id: string) => string }

/** The names a rule's tag keys and program ids stand for, in the reader's language. */
export function ruleNames(t: TFunction, lang: Lang, tagNames: AllProgramRules['tagNames'], programs: readonly ProgramRow[]): RuleNames {
  const pick = (x: { nameEn: string; nameAr: string }) => (lang === 'ar' ? x.nameAr : x.nameEn) || x.nameEn;
  return {
    tag: (key) => { const x = tagNames[key]; return x ? pick(x) : key.replaceAll('_', ' '); },
    program: (id) => { const p = programs.find((x) => x.id === id); return p ? pick(p) : t('programs.anotherProgram'); },
  };
}

/** One value a rule compares with, or a fact of the sample family, in words. */
export function ruleValue(t: TFunction, field: string, v: unknown, names: RuleNames): string {
  if (typeof v === 'boolean') return t(v ? 'common.yes' : 'common.no');
  const s = String(v);
  if (field === 'tags' || field === 'headTags') return names.tag(s);
  if (field === 'enrolments') return names.program(s);
  if (field === 'familyType') return t(`intake.familyType.${s}`, { defaultValue: s });
  if (field === 'housing') return t(`intake.housing.${s}`, { defaultValue: s });
  if (field === 'highestUrgency') return t(`intake.medical.urgencies.${s}`, { defaultValue: s });
  return s;
}

export interface RuleChip { tone: 'tag' | 'info' | 'muted'; text: string }

/**
 * "Families suggested by": a tag the family has is a tan chip, any other condition a blue one, no rule a grey one. "Not already in this
 * program" goes without saying and is left out, as in the mockup.
 */
export function ruleChips(t: TFunction, lang: Lang, programId: string, rules: readonly Condition[], names: RuleNames): RuleChip[] {
  const said = rules.filter((c) => !(c.field === 'enrolments' && c.op === 'does_not_include' && c.value === programId));
  if (rules.length === 0) return [{ tone: 'muted', text: t('programs.noRule') }];
  return (said.length ? said : rules).map((c): RuleChip => {
    if (c.op === 'includes' && (c.field === 'tags' || c.field === 'headTags')) {
      return { tone: 'tag', text: t(c.field === 'tags' ? 'programs.tagRule' : 'programs.headTagRule', { tag: names.tag(String(c.value)) }) };
    }
    const f = HOUSEHOLD_FIELDS.find((x) => x.id === c.field);
    const value = (Array.isArray(c.value) ? c.value : [c.value]).map((v) => ruleValue(t, c.field, v, names)).join(lang === 'ar' ? '، ' : ', ');
    return { tone: 'info', text: `${f ? (lang === 'ar' ? f.labelAr : f.labelEn) : c.field} ${t(`ruleEditor.ops.${c.op}`)} ${value}` };
  });
}

/** A refused program write (create, change, offer): its own text by the API's error code, never its English message. */
export const programError = (e: unknown, action: 'create' | 'patch' | 'attach'): { key: string; vars: Record<string, string> } => {
  if (!(e instanceof ApiError)) return { key: 'programs.err.network', vars: {} };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as { error?: string; code?: string };
  if (b.error === 'program_code_exists') return { key: 'programs.err.codeExists', vars: { code: b.code ?? '' } };
  if (b.error === 'program_not_found') return { key: 'programs.err.notFound', vars: {} };
  if (e.status === 403) return { key: 'programs.err.forbidden', vars: {} };
  if (e.status === 404) return { key: 'programs.err.attachNotFound', vars: {} };
  if (e.status === 422) return { key: action === 'create' ? 'programs.err.invalid' : 'programs.err.unknown', vars: {} };
  return { key: 'programs.err.unknown', vars: {} };
};

/** The code suggested from an English name: "Ramadan Cash – Widows" gives "ramadan_cash_widows". */
export const codeFrom = (nameEn: string): string => nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/, '');

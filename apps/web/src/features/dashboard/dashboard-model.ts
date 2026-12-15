import { averageDays, spanDays, MAX_PERIOD_DAYS, type DashboardFigures, type DashboardResponse, type Period } from '@bms/shared';
import { formatDay, localeFor, type Lang } from '../../i18n/format';

export const STANDARD_PERIODS = ['month', 'd30', 'quarter', 'year'] as const;
export type StandardKind = (typeof STANDARD_PERIODS)[number];
const isStandard = (v: string | null): v is StandardKind => STANDARD_PERIODS.some((p) => p === v);

/** A custom range as typed: either date may still be empty while the user is choosing. */
export type DraftPeriod = { kind: StandardKind } | { kind: 'custom'; from: string; to: string };

/** The period in the URL: `?period=month|d30|quarter|year`, or `?from=&to=` for a custom range. Month by default. */
export function readPeriod(sp: URLSearchParams): Period {
  const from = sp.get('from');
  const to = sp.get('to');
  if (from && to) return { kind: 'custom', from, to };
  const p = sp.get('period');
  return { kind: isStandard(p) ? p : 'month' };
}

/** A copy of `sp` carrying `p`; other params stay. */
export function writePeriod(sp: URLSearchParams, p: Period): URLSearchParams {
  const next = new URLSearchParams(sp);
  next.delete('period'); next.delete('from'); next.delete('to');
  if (p.kind === 'custom') { next.set('from', p.from); next.set('to', p.to); } else next.set('period', p.kind);
  return next;
}

/** What the browser can tell before asking: a custom range that is backwards or longer than 366 days. The server also checks the future. */
export function periodProblem(p: DraftPeriod): { code: 'period_invalid'; params: { maxDays: string } } | null {
  if (p.kind !== 'custom' || !p.from || !p.to) return null;
  if (p.from > p.to || spanDays(p.from, p.to) > MAX_PERIOD_DAYS) return { code: 'period_invalid', params: { maxDays: String(MAX_PERIOD_DAYS) } };
  return null;
}

/** Share of one outcome among decisions: approved / (approved + waiting list + denied). Null with no decisions. */
export function percentOfDecisions(count: number, a: DashboardFigures['period']['applications']): number | null {
  const total = a.approved + a.waitingList + a.denied;
  return total > 0 ? Math.round((count / total) * 100) : null;
}

export function percentText(count: number, a: DashboardFigures['period']['applications'], lang: Lang): string {
  const p = percentOfDecisions(count, a);
  return p === null ? '—' : `${new Intl.NumberFormat(localeFor(lang), { numberingSystem: 'latn' }).format(p)}%`;
}

/** The time of the figures in the browser's zone (or `timeZone`, for tests). */
export function asOfText(iso: string, lang: Lang, timeZone?: string): string {
  return new Intl.DateTimeFormat(localeFor(lang), {
    dateStyle: 'medium', timeStyle: 'short', numberingSystem: 'latn', ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}

/** Whole US dollars from minor units (cents), half rounded up in magnitude; a negative keeps its minus sign. Isolated LTR in Arabic. */
export function usdText(minor: string, lang: Lang, approx = true): string {
  const n = BigInt(minor);
  const abs = n < 0n ? -n : n;
  const dollars = (abs + 50n) / 100n;
  const body = `${n < 0n && dollars > 0n ? '-' : ''}$${new Intl.NumberFormat('en', { useGrouping: true }).format(dollars)}`;
  const text = approx ? `≈ ${body}` : body;
  return lang === 'ar' ? `⁦${text}⁩` : text;
}

/** The gross / reversed pair, only when something was reversed in the period. */
export function grossReversed(a: DashboardFigures['period']['assistance'], lang: Lang): { gross: string; reversed: string } | null {
  if (BigInt(a.reversedUsdMinor) <= 0n) return null;
  return { gross: usdText(a.grossUsdMinor, lang, false), reversed: usdText(a.reversedUsdMinor, lang, false) };
}

/** "3.5" (one decimal), or null when there were no decisions. */
export function averageText(seconds: number, n: number, lang: Lang): string | null {
  const d = averageDays(seconds, n);
  return d === null ? null : new Intl.NumberFormat(localeFor(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1, numberingSystem: 'latn' }).format(d);
}

const rangeOf = (from: string, to: string, lang: Lang) => `${formatDay(from, lang)} – ${formatDay(to, lang)}`;

/** One range when every country shares it; otherwise one line per country. */
export function rangeInfo(data: DashboardResponse, lang: Lang): { same: boolean; text: string; perCountry: Array<{ name: string; range: string }> } {
  const first = data.countries[0];
  const text = first ? rangeOf(first.from, first.to, lang) : '';
  if (data.combined.sameRange) return { same: true, text, perCountry: [] };
  return { same: false, text, perCountry: data.countries.map((c) => ({ name: c.name, range: rangeOf(c.from, c.to, lang) })) };
}

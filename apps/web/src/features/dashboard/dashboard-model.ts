import { averageDays, spanDays, MAX_PERIOD_DAYS, CURRENCY_DIGITS, type CurrencyCode, type DashboardFigures, type DashboardResponse, type Period } from '@bms/shared';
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

/** A bar's width in whole percent of the largest value: never below 0 or above 100, and 0 when the largest is 0 or negative. */
export function barPct(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 100));
}

/** "52%" of `total`, or "—" when the total is 0. */
export function sharePct(value: number, total: number, lang: Lang): string {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return '—';
  return `${new Intl.NumberFormat(localeFor(lang), { numberingSystem: 'latn' }).format(Math.round((value / total) * 100))}%`;
}

type ByProgram = DashboardFigures['period']['assistance']['byProgram'][number];

/** Programs by net USD, largest first; each bar is relative to the first. A first value of zero or less gives zero-width bars. */
export function programBars(rows: readonly ByProgram[]): Array<ByProgram & { pct: number }> {
  const sorted = [...rows].sort((a, b) => {
    const d = BigInt(b.netUsdMinor) - BigInt(a.netUsdMinor);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });
  const top = sorted[0] ? BigInt(sorted[0].netUsdMinor) : 0n;
  return sorted.map((r) => {
    const v = BigInt(r.netUsdMinor);
    // Basis points keep the division exact for large amounts; no Number() of a huge bigint.
    const pct = top <= 0n || v <= 0n ? 0 : Math.min(100, Number((v * 10000n) / top) / 100);
    return { ...r, pct: Math.round(pct) };
  });
}

/** A country's local net totals per currency, "EGP 1,096,425", joined by " · ". Empty when nothing was given. */
export function localTotals(byCurrency: DashboardFigures['period']['assistance']['byCurrency'], lang: Lang): string {
  const parts = byCurrency.map((c) => {
    const n = BigInt(c.netMinor);
    const abs = n < 0n ? -n : n;
    const unit = 10n ** BigInt(CURRENCY_DIGITS[c.currency as CurrencyCode] ?? 2);
    const whole = (abs + unit / 2n) / unit;
    return `${c.currency} ${n < 0n && whole > 0n ? '-' : ''}${new Intl.NumberFormat('en', { useGrouping: true }).format(whole)}`;
  });
  const text = parts.join(' · ');
  return lang === 'ar' && text ? `\u2066${text}\u2069` : text;
}

export type AttentionKey = keyof DashboardFigures['current']['attention']['openReview'] | 'assistanceNeedsReview' | 'duplicates' | 'pendingRateEvents' | 'reversalRequests' | 'distributionsWithoutSheet' | 'messageProblems';

const REVIEW_KINDS_LINKED = ['application', 'missing_documents', 'safeguarding_visit', 'zakat_review'] as const;

/** The "needs attention" rows: only those above zero, each with where it is handled. The total is their sum. */
export function attentionRows(a: DashboardFigures['current']['attention']): { rows: Array<{ key: AttentionKey; count: number; to: string }>; total: number } {
  const all: Array<{ key: AttentionKey; count: number; to: string }> = [
    ...REVIEW_KINDS_LINKED.map((k) => ({ key: k, count: a.openReview[k], to: `/review?kind=${k}` })),
    { key: 'assistanceNeedsReview', count: a.assistanceNeedsReview, to: '/review?view=money' },
    { key: 'duplicates', count: a.duplicates, to: '/review?view=distributions' },
    { key: 'pendingRateEvents', count: a.pendingRateEvents, to: '/review?view=money' },
    { key: 'reversalRequests', count: a.reversalRequests, to: '/review?view=money' },
    { key: 'distributionsWithoutSheet', count: a.distributionsWithoutSheet, to: '/distributions?filter=without_sheet' },
    { key: 'messageProblems', count: a.messageProblems, to: '/review?kind=message_problem' },
  ];
  const rows = all.filter((r) => r.count > 0);
  return { rows, total: rows.reduce((s, r) => s + r.count, 0) };
}

/** A pending application is late after 7 days of waiting. */
export const LATE_AFTER_DAYS = 7;
export const isLate = (waitingDays: number): boolean => waitingDays > LATE_AFTER_DAYS;

/** The countries where a permission is held among the chosen ones (ids only). */
export const holders = (chosen: readonly string[], held: ReadonlySet<string>): string[] => chosen.filter((id) => held.has(id));

import { CURRENCY_DIGITS, averageDays, type CurrencyCode, type DashboardFigures, type ExportSection } from '@bms/shared';
import { esc } from './esc';
import { bar, documentShell, footerLine } from './layout';
import type { DashboardExportData } from './types';
import { pdfTHtml, fmtDecimal, fmtInstant, fmtInt, fmtMinor, fmtRange, fmtUsd, pdfT, type PdfLang } from './pdf-strings';

/** The sections in the order the dashboard shows them; the export's own order does not matter. */
const ORDER: ExportSection[] = ['key_figures', 'applications', 'people_served', 'assistance'];

/** Shape of `report_data` for a dashboard export (ExportDataSchema, kind 'dashboard'): countries with their ranges, the combined figures, the chosen sections. */
export type MetricsInput = DashboardExportData;

const scope = (text: string): string => `<span class="scope">${esc(text)}</span>`;
const num = (lang: PdfLang, n: number): string => `<span class="num">${esc(fmtInt(lang, n))}</span>`;
const tile = (label: string, value: string, sub = ''): string =>
  `<div class="tile"><div class="n">${value}</div><div class="l">${esc(label)}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;

function section(key: ExportSection, title: string, scopeText: string | null, inner: string): string {
  return `<section data-section="${key}"><div class="sec-head"><h2>${esc(title)}</h2>${scopeText ? scope(scopeText) : ''}</div>${inner}</section>`;
}

function share(n: number, total: number): number {
  return total > 0 ? (n / total) * 100 : 0;
}

function keyFigures(lang: PdfLang, f: DashboardFigures): string {
  const t = (k: string, p?: Record<string, string | number>) => pdfT(lang, k, p);
  const a = f.period.assistance;
  const usd = (m: string): string => `<span class="num">${esc(fmtUsd(lang, m))}</span>`;
  const reversals = a.reversalEvents > 0 || a.reversedUsdMinor !== '0';
  const usdSub = reversals
    ? `${esc(t('gross'))} ${usd(a.grossUsdMinor)} · ${esc(t('reversed'))} ${usd(a.reversedUsdMinor)} · ${esc(t('net'))} ${usd(a.netUsdMinor)}`
    : '';
  const now = [
    tile(t('activeFamilies'), num(lang, f.current.activeFamilies)),
    tile(t('activeAdults'), num(lang, f.current.activeAdults), f.current.ageUnknown > 0 ? pdfTHtml(lang, 'ageUnknown', { n: fmtInt(lang, f.current.ageUnknown) }) : ''),
    tile(t('dependents'), num(lang, f.current.dependents)),
  ].join('');
  const period = [
    tile(t('given'), `<span class="num">${esc(fmtUsd(lang, a.netUsdMinor))}</span>`, usdSub),
    tile(t('events'), num(lang, a.events), reversals ? `${esc(t('reversalEvents'))}: ${num(lang, a.reversalEvents)}` : ''),
    tile(t('newFamilies'), num(lang, f.period.registrations.newFamilies)),
    tile(t('newAdults'), num(lang, f.period.registrations.newAdults)),
  ].join('');
  const pending = a.pendingRateEvents > 0 ? `<div class="note">${pdfTHtml(lang, 'pendingRate', { n: fmtInt(lang, a.pendingRateEvents) })}</div>` : '';
  return `<div class="sub">${scope(t('scopeNow'))}</div><div class="tiles">${now}</div>`
    + `<div class="sub" data-scope="period">${scope('{period}')}</div><div class="tiles">${period}</div>${pending}`;
}

function applications(lang: PdfLang, f: DashboardFigures): string {
  const t = (k: string, p?: Record<string, string | number>) => pdfT(lang, k, p);
  const p = f.period.applications;
  const avg = (seconds: number, n: number): string => {
    const d = averageDays(seconds, n);
    return d === null ? esc(t('noAverage')) : pdfTHtml(lang, 'days', { n: fmtDecimal(lang, d) });
  };
  const row = (label: string, n: number, avgText: string): string =>
    `<tr><td class="wrap">${esc(label)}</td><td class="num">${esc(fmtInt(lang, n))}</td><td>${avgText}</td></tr>`;
  return `<table class="data"><thead><tr><th>${esc(t('status'))}</th><th class="num">${esc(t('count'))}</th><th>${esc(t('avgTime'))}</th></tr></thead><tbody>`
    + row(t('received'), p.received, esc(t('noAverage')))
    + row(t('approved'), p.approved, avg(p.secondsApproved, p.approved))
    + row(t('waitingList'), p.waitingList, avg(p.secondsWaitingList, p.waitingList))
    + row(t('denied'), p.denied, avg(p.secondsDenied, p.denied))
    + `</tbody></table>`
    + `<div class="sub">${scope(t('scopeNow'))}</div><div class="tiles">${tile(t('pending'), num(lang, f.current.applicationsPending))}</div>`;
}

function peopleServed(lang: PdfLang, f: DashboardFigures): string {
  const t = (k: string) => pdfT(lang, k);
  const r = f.period.reach;
  const total = r.householdMembersReached;
  const bars = (items: Array<[string, number]>): string =>
    `<div class="bars">${items.map(([label, n]) => `<div class="brow"><div class="wrap">${esc(label)}</div>${bar(share(n, total))}<div class="num">${esc(fmtInt(lang, n))}</div></div>`).join('')}</div>`;
  const tiles = [tile(t('directBeneficiaries'), num(lang, r.directBeneficiaries)), tile(t('householdsServed'), num(lang, r.householdsServed)), tile(t('membersReached'), num(lang, total))].join('');
  const gender = bars([[t('female'), r.gender.female], [t('male'), r.gender.male], [t('unknown'), r.gender.unknown]]);
  const age = bars((Object.keys(r.age) as Array<keyof typeof r.age>).map((k) => [t(`ageBands.${k}`), r.age[k]] as [string, number]));
  return `<div class="tiles">${tiles}</div><div class="note">${esc(t('peopleServedReversedNote'))}</div><div class="cols2"><div><div class="sub">${esc(t('gender'))}</div>${gender}</div><div><div class="sub">${esc(t('age'))}</div>${age}</div></div>`;
}

function assistance(lang: PdfLang, d: MetricsInput): string {
  const t = (k: string, p?: Record<string, string | number>) => pdfT(lang, k, p);
  const f = d.combined;
  const a = f.period.assistance;
  const name = (p: { nameEn: string; nameAr: string }): string => (lang === 'ar' ? p.nameAr || p.nameEn : p.nameEn || p.nameAr);
  if (a.events === 0 && a.reversalEvents === 0 && a.byProgram.length === 0) return `<p class="empty">${esc(t('empty'))}</p>`;
  const reversals = a.reversalEvents > 0 || a.reversedUsdMinor !== '0';
  const tiles = [tile(t('events'), num(lang, a.events)), tile(t('staff'), num(lang, a.staff)), tile(t('programs'), num(lang, a.programs))].join('');
  const usd = reversals
    ? `<div class="tiles">${tile(t('gross'), `<span class="num">${esc(fmtUsd(lang, a.grossUsdMinor))}</span>`)}${tile(t('reversed'), `<span class="num">${esc(fmtUsd(lang, a.reversedUsdMinor))}</span>`, `${esc(t('reversalEvents'))}: ${num(lang, a.reversalEvents)}`)}${tile(t('net'), `<span class="num">${esc(fmtUsd(lang, a.netUsdMinor))}</span>`)}</div>`
    : '';
  const maxEvents = Math.max(0, ...a.byProgram.map((p) => p.events));
  const programs = a.byProgram.length
    ? `<div class="sub">${esc(t('byProgram'))}</div><table class="data"><thead><tr><th>${esc(t('program'))}</th><th class="num">${esc(t('events'))}</th><th class="barcell"></th><th class="num">${esc(t('netUsd'))}</th></tr></thead><tbody>`
      + a.byProgram.map((p) => `<tr><td class="wrap">${esc(name(p))}</td><td class="num">${esc(fmtInt(lang, p.events))}</td><td class="barcell">${bar(share(p.events, maxEvents))}</td><td class="num">${esc(fmtUsd(lang, p.netUsdMinor))}</td></tr>`).join('')
      + `</tbody></table>`
    : '';
  const byCountry = d.countries.length > 1
    ? `<div class="sub">${esc(t('byCountry'))}</div><table class="data"><thead><tr><th>${esc(t('country'))}</th><th class="num">${esc(t('events'))}</th><th class="num">${esc(t('netUsd'))}</th></tr></thead><tbody>`
      + d.countries.map((c) => `<tr><td class="wrap">${esc(c.name)}</td><td class="num">${esc(fmtInt(lang, c.figures.period.assistance.events))}</td><td class="num">${esc(fmtUsd(lang, c.figures.period.assistance.netUsdMinor))}</td></tr>`).join('')
      + `</tbody></table>`
    : '';
  const currencies = a.byCurrency.length
    ? `<div class="sub">${esc(t('byCurrency'))}</div><table class="data"><thead><tr><th>${esc(t('currency'))}</th><th class="num">${esc(t('gross'))}</th>${reversals ? `<th class="num">${esc(t('reversed'))}</th><th class="num">${esc(t('net'))}</th>` : ''}</tr></thead><tbody>`
      + a.byCurrency.map((c) => {
        const digits = CURRENCY_DIGITS[c.currency as CurrencyCode] ?? 2;
        return `<tr><td class="wrap">${esc(c.currency)}</td><td class="num">${esc(fmtMinor(lang, c.grossMinor, digits))}</td>${reversals ? `<td class="num">${esc(fmtMinor(lang, c.reversedMinor, digits))}</td><td class="num">${esc(fmtMinor(lang, c.netMinor, digits))}</td>` : ''}</tr>`;
      }).join('') + `</tbody></table>`
    : '';
  const pending = a.pendingRateEvents > 0 ? `<div class="note">${pdfTHtml(lang, 'pendingRate', { n: fmtInt(lang, a.pendingRateEvents) })}</div>` : '';
  return `<div class="tiles">${tiles}</div>${usd}${pending}${programs}${byCountry}${currencies}`;
}

/** The metrics report: header, the chosen sections (each with its scope label), the footer line. Every dynamic value goes through esc(). */
export function metricsHtml(d: MetricsInput): string {
  const lang = d.lang;
  const t = (k: string, p?: Record<string, string | number>) => pdfT(lang, k, p);
  const first = d.countries[0]!;
  const periodText = d.sameRange ? fmtRange(lang, first.from, first.to) : t('scopeEach');
  const ranges = d.sameRange ? '' : `<table class="ranges"><caption>${esc(t('rangeTable'))}</caption><tbody>${d.countries.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(fmtRange(lang, c.from, c.to))}</td></tr>`).join('')}</tbody></table>`;
  const head = `<header class="head"><div class="brand">${esc(t('brand'))}</div><h1>${esc(t('title'))}</h1>`
    + (d.sameRange ? `<p class="meta">${esc(t('period'))}: ${esc(periodText)}</p>` : '')
    + `<p class="meta">${esc(t('countries'))}: ${esc(d.countries.map((c) => c.name).join(', '))}</p>`
    + `<p class="meta">${esc(t('asOf', { time: fmtInstant(lang, d.asOf, d.displayTimeZone) }))}</p>`
    + (d.sections.some((s) => s === 'key_figures' || s === 'assistance') ? `<p class="meta">${esc(t('exactNote'))}</p>` : '')
    + `${ranges}</header>`;
  const f = d.combined;
  const bodies: Record<ExportSection, () => string> = {
    key_figures: () => section('key_figures', t('sections.key_figures'), null, keyFigures(lang, f).replaceAll('{period}', esc(periodText))),
    applications: () => section('applications', t('sections.applications'), periodText, applications(lang, f)),
    people_served: () => section('people_served', t('sections.people_served'), periodText, peopleServed(lang, f)),
    assistance: () => section('assistance', t('sections.assistance'), periodText, assistance(lang, d)),
  };
  const chosen = ORDER.filter((s) => d.sections.includes(s)).map((s) => bodies[s]()).join('');
  return documentShell(lang, t('title'), `${head}${chosen}${footerLine(lang)}`);
}

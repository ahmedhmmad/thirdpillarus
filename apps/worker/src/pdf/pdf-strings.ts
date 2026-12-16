import ar from '@bms/shared/src/i18n/ar.json';
import en from '@bms/shared/src/i18n/en.json';

import { esc } from './esc';

export type PdfLang = 'en' | 'ar';

const catalogs: Record<PdfLang, { pdf: Record<string, unknown> }> = { en, ar };

/** `pdf.*` text in the export's language, with `{name}` placeholders filled. Throws on a missing key: a PDF with a hole is worse than a failed job. */
export function pdfT(lang: PdfLang, key: string, params: Record<string, string | number> = {}): string {
  let cur: unknown = catalogs[lang].pdf;
  for (const part of key.split('.')) cur = (cur as Record<string, unknown> | undefined)?.[part];
  if (typeof cur !== 'string') throw new Error(`missing pdf string ${lang}:pdf.${key}`);
  return cur.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`));
}

/** Like pdfT, but returns HTML: the text is escaped and each value is an isolated left-to-right `.num` span, so amounts and counts do not scramble inside Arabic sentences. */
export function pdfTHtml(lang: PdfLang, key: string, params: Record<string, string | number> = {}): string {
  const raw = pdfT(lang, key, {});
  return esc(raw).replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? `<span class="num">${esc(params[k])}</span>` : `{${k}}`));
}

/** Latin digits in Arabic too (ar-u-nu-latn). */
const locale = (lang: PdfLang): string => `${lang}-u-nu-latn`;

export const fmtInt = (lang: PdfLang, n: number): string => new Intl.NumberFormat(locale(lang)).format(Number.isFinite(n) ? n : 0);

/** Exactly one decimal, as the dashboard shows it: 4.5 and 4.0. */
export const fmtDecimal = (lang: PdfLang, n: number): string => new Intl.NumberFormat(locale(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number.isFinite(n) ? n : 0);

/** A minor-units integer string as a decimal amount with grouping, e.g. ('8642000', 2) -> '86,420.00'. Exact: no floating point. */
export function fmtMinor(lang: PdfLang, minor: string, digits = 2): string {
  const neg = minor.startsWith('-');
  const abs = BigInt(neg ? minor.slice(1) : minor);
  const base = 10n ** BigInt(digits);
  const whole = new Intl.NumberFormat(locale(lang)).format(abs / base);
  const frac = digits > 0 ? `.${(abs % base).toString().padStart(digits, '0')}` : '';
  return `${neg && abs > 0n ? '-' : ''}${whole}${frac}`;
}

export const fmtUsd = (lang: PdfLang, minor: string): string => {
  const s = fmtMinor(lang, minor, 2);
  return s.startsWith('-') ? `-$${s.slice(1)}` : `$${s}`;
};

/** 'As of' style instant in the requester's zone, e.g. '11 Dec 2026, 12:30 AM'. */
export function fmtInstant(lang: PdfLang, iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale(lang), { timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(/[\u202f\u00a0]/g, ' ');
}

/** A calendar date (no time zone shift): '2026-12-01' -> '1 Dec 2026'. */
export function fmtDate(lang: PdfLang, ymd: string): string {
  return new Intl.DateTimeFormat(locale(lang), { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${ymd}T00:00:00Z`));
}

export const fmtRange = (lang: PdfLang, from: string, to: string): string => pdfT(lang, 'period_range', { from: fmtDate(lang, from), to: fmtDate(lang, to) });

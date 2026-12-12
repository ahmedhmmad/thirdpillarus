import type { Money } from '@bms/shared';

export type Lang = 'ar' | 'en';

/** Arabic always uses Latin digits (ar-u-nu-latn); never Arabic-Indic. */
export const localeFor = (lang: Lang): string => (lang === 'ar' ? 'ar-u-nu-latn' : 'en');

export function formatNumber(n: number | bigint, lang: Lang): string {
  return new Intl.NumberFormat(localeFor(lang), { useGrouping: true, numberingSystem: 'latn' }).format(n);
}

/**
 * Formats from Money's exact string form: only the integer part (a bigint) goes through
 * Intl for grouping; decimals are kept verbatim. No floats.
 */
export function formatMoney(m: Money, lang: Lang): string {
  const raw = m.toString();
  const neg = raw.startsWith('-');
  const [int = '0', frac] = (neg ? raw.slice(1) : raw).split('.');
  const grouped = new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(int));
  const text = `${neg ? '-' : ''}${grouped}${frac ? `.${frac}` : ''} ${m.currency}`;
  // In Arabic text, isolate the amount as LTR so the sign and currency do not reorder.
  return lang === 'ar' ? `⁦${text}⁩` : text;
}

const ZONE_LABEL: Record<string, Record<Lang, string>> = {
  'Asia/Gaza': { en: 'Gaza time', ar: 'بتوقيت غزة' },
  'Asia/Hebron': { en: 'West Bank time', ar: 'بتوقيت الضفة الغربية' },
  'Africa/Cairo': { en: 'Egypt time', ar: 'بتوقيت مصر' },
  'Asia/Amman': { en: 'Jordan time', ar: 'بتوقيت الأردن' },
};

/** Formats d in the country's zone; appends a "(Gaza time)"-style label when the viewer's zone differs. */
export function formatDate(d: Date, countryTz: string, viewerTz: string, lang: Lang): string {
  const text = new Intl.DateTimeFormat(localeFor(lang), {
    timeZone: countryTz,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    numberingSystem: 'latn',
  }).format(d);
  if (countryTz === viewerTz) return text;
  const label = ZONE_LABEL[countryTz]?.[lang] ?? countryTz;
  return `${text} (${label})`;
}

/** A calendar date only (no time, no zone label), Latin digits in Arabic. The instant is read in UTC. */
export function formatDay(iso: string, lang: Lang): string {
  return new Intl.DateTimeFormat(localeFor(lang), { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(iso));
}

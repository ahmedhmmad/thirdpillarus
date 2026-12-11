import { normalizeDigits } from './digits';

/**
 * Normalizes a phone number to E.164 ("+" and digits only).
 * Strips spaces, dashes, dots and parentheses, converts Arabic-Indic digits, and with a country
 * code drops a single leading 0 (national format). Returns null when the result is not a valid E.164 number.
 */
export function normalizePhone(raw: string, countryPhoneCode?: string): string | null {
  let s = normalizeDigits(raw).replace(/[\s\-.()]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!s.startsWith('+')) {
    if (!countryPhoneCode) return null;
    const cc = normalizeDigits(countryPhoneCode).replace(/[\s\-+]/g, '');
    if (!/^\d{1,3}$/.test(cc)) return null;
    s = `+${cc}${s.startsWith('0') ? s.slice(1) : s}`;
  }
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : null;
}

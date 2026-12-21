import type { Lang } from './types';

export type FlagKind = 'palestine' | 'egypt' | null;
export interface CountryLook {
  flag: FlagKind;
  /** The short label beside the flag: GAZA, EGYPT. */
  label: Record<Lang, string>;
  /** The line under the holder's name, before the household size. */
  line: Record<Lang, string>;
}

/**
 * How each country shows on its card (DigitalID.dc.html for Gaza, DigitalIDEgypt.dc.html for Egypt). A country with no entry
 * gets its own name and no flag, so a new country never breaks the page.
 */
export function countryLook(country: { code: string; nameAr: string; nameEn: string }): CountryLook {
  switch (country.code) {
    case 'GZ': return { flag: 'palestine', label: { en: 'GAZA', ar: 'غزة' }, line: { en: 'Palestine – Gaza', ar: 'فلسطين – غزة' } };
    case 'WB': return { flag: 'palestine', label: { en: 'WEST BANK', ar: 'الضفة الغربية' }, line: { en: 'Palestine – West Bank', ar: 'فلسطين – الضفة الغربية' } };
    case 'EG': return { flag: 'egypt', label: { en: 'EGYPT', ar: 'مصر' }, line: { en: 'Egypt', ar: 'مصر' } };
    default: return { flag: null, label: { en: country.nameEn.toUpperCase(), ar: country.nameAr }, line: { en: country.nameEn, ar: country.nameAr } };
  }
}

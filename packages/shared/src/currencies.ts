export const CURRENCY_CODES = ['USD', 'EGP', 'ILS', 'JOD'] as const;
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

/** Number of minor-unit decimals per currency. */
export const CURRENCY_DIGITS: Record<CurrencyCode, 2 | 3> = {
  USD: 2,
  EGP: 2,
  ILS: 2,
  JOD: 3,
};

import { sql, type Kysely } from 'kysely';
import { countryForms, type CurrencyCode } from '@bms/shared';
import type { DB } from '../../platform/db';
import { CountryError } from './countries.errors';

/** Refuses a new amount in USD where the country turned that off. Not for what a phone already gave out, nor for reversals. */
export async function assertUsdAllowed(tx: Kysely<DB>, countryId: string, currency: CurrencyCode): Promise<void> {
  if (currency !== 'USD') return;
  const c = (await sql<{ code: string; name_en: string; currency: string; settings: Record<string, unknown> }>`
    select code, name_en, trim(currency) as currency, settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
  if (!c || c.currency === 'USD' || countryForms(c.code, c.settings).allowUsd) return;
  throw new CountryError('usd_not_allowed', `US dollars are turned off in ${c.name_en}, so nothing was saved. Enter the amount in ${c.currency}, or ask a System Admin to allow USD in Country settings.`, { countryName: c.name_en, currency: c.currency });
}

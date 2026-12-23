import { sql, type Kysely } from 'kysely';
import type { FieldHub } from '@bms/shared';
import type { DB } from '../../platform/db';

/**
 * The hub that phones may use now: registered, not released or replaced, and still able to host (app.field_hub_replaceable).
 * Row-level security shows registrations to the staff of the distribution only, so anyone else gets null.
 */
export async function usableHub(tx: Kysely<DB>, countryId: string, distributionId: string): Promise<FieldHub | null> {
  return (await sql<FieldHub>`
    select h.device_id as "deviceId", h.fingerprint from field_hubs h
    where h.distribution_id = ${distributionId}::uuid and h.country_id = ${countryId}::uuid and h.replaced_at is null
      and not app.field_hub_replaceable(h.distribution_id)`.execute(tx)).rows[0] ?? null;
}

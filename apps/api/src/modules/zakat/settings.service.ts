import { ForbiddenException, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { ZakatSettings, ZakatSettingsInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface SettingsRow extends ZakatSettings {
  id: string;
  countryId: string | null;
  priceSource: 'global' | 'local';
  /** null = ad hoc */
  reassessMonths: 6 | 12 | 24 | null;
  reason: string;
  reference: string;
  effectiveFrom: string;
  createdAt: string;
}

interface DbSettings {
  id: string;
  country_id: string | null;
  gold_nisab_grams: string;
  silver_nisab_grams: string;
  threshold_metal: 'gold' | 'silver';
  price_source: 'global' | 'local';
  banu_hashim_may_receive: boolean;
  reassess_months: number | null;
  child_rule: 'follow_guardian' | 'own_wealth_only';
  reason: string;
  reference: string;
  effective_from: Date;
  created_at: Date;
}

const COLS = sql`id, country_id, gold_nisab_grams::text, silver_nisab_grams::text, threshold_metal, price_source, banu_hashim_may_receive,
  reassess_months, child_rule, reason, reference, effective_from, created_at`;

const toRow = (r: DbSettings): SettingsRow => ({
  id: r.id,
  countryId: r.country_id,
  goldNisabGrams: r.gold_nisab_grams,
  silverNisabGrams: r.silver_nisab_grams,
  thresholdMetal: r.threshold_metal,
  priceSource: r.price_source,
  banuHashimMayReceive: r.banu_hashim_may_receive,
  reassessMonths: r.reassess_months as SettingsRow['reassessMonths'],
  childRule: r.child_rule,
  reason: r.reason,
  reference: r.reference,
  effectiveFrom: r.effective_from.toISOString(),
  createdAt: r.created_at.toISOString(),
});

@Injectable()
export class SettingsService {
  /** The country's own newest version if it has one, else the newest global version; null when neither exists (nothing is assumed). */
  async currentSettings(tx: Kysely<DB>, countryId: string | null): Promise<SettingsRow | null> {
    const r = await sql<DbSettings>`
      select ${COLS} from zakat_settings_versions
      where effective_from <= now() and (country_id is null or country_id = ${countryId}::uuid)
      order by (country_id is not null) desc, effective_from desc, created_at desc, id desc limit 1`.execute(tx);
    return r.rows[0] ? toRow(r.rows[0]) : null;
  }

  /** The current settings for a country (or global) and the version history of that scope, newest first. */
  async get(ctx: RequestCtx, countryId: string | null): Promise<{ current: SettingsRow | null; versions: SettingsRow[] }> {
    if (countryId && !ctx.countryIds.includes(countryId)) throw new ForbiddenException();
    return withTx(ctx, async (tx) => {
      const versions = await sql<DbSettings>`
        select ${COLS} from zakat_settings_versions
        where country_id is not distinct from ${countryId}::uuid
        order by effective_from desc, created_at desc, id desc limit 200`.execute(tx);
      return { current: await this.currentSettings(tx, countryId), versions: versions.rows.map(toRow) };
    });
  }

  /** Writes a new version. Nothing is reassessed here: people move to the new rules at their next assessment or the daily recheck. */
  async create(ctx: RequestCtx, input: ZakatSettingsInput): Promise<SettingsRow> {
    if (input.countryId && !ctx.countryIds.includes(input.countryId)) throw new ForbiddenException();
    return withTx(ctx, async (tx) => {
      const r = await sql<DbSettings>`
        insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive,
                                             reassess_months, child_rule, reason, reference)
        values (${input.countryId}::uuid, ${input.goldNisabGrams}::numeric, ${input.silverNisabGrams}::numeric, ${input.thresholdMetal}, ${input.priceSource},
                ${input.banuHashimMayReceive}, ${input.reassessMonths}::smallint, ${input.childRule}, ${input.reason}, ${input.reference})
        returning ${COLS}`.execute(tx);
      const row = toRow(r.rows[0]!);
      await sql`select app.audit_business('zakat_settings', ${input.reason}, ${JSON.stringify({ settingsVersionId: row.id, reference: input.reference, ...(input.countryId ? { countryId: input.countryId } : {}) })}::jsonb)`.execute(tx);
      return row;
    });
  }
}

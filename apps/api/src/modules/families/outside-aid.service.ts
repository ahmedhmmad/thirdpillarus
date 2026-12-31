import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { CreateOutsideAidInput, OutsideAidEntry, UpdateOutsideAidInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

interface Row { id: string; organisation: string; aid_type: string; amount: string | null; currency: string | null; from_date: string; to_date: string | null; note: string | null; frequency: string | null; given_to: { ar: string | null; en: string | null } | null; created_at: Date }
const COLS = sql`id, organisation, aid_type, amount::text as amount, currency::text as currency, from_date::text as from_date, to_date::text as to_date, note, frequency,
  (select jsonb_build_object('ar', p.name_ar, 'en', p.name_en) from persons p where p.id = given_to_person_id) as given_to, created_at`;
const shape = (r: Row): OutsideAidEntry => ({
  id: r.id, organisation: r.organisation, aidType: r.aid_type, amount: r.amount, currency: r.currency,
  fromDate: r.from_date, toDate: r.to_date, note: r.note, frequency: r.frequency, givenToName: r.given_to, createdAt: r.created_at.toISOString(),
});

/** A record of another country answers 404 (RLS and the country filter). The to-date may not come before the from-date. */
@Injectable()
export class OutsideAidService {
  async list(ctx: RequestCtx, countryId: string, householdId: string): Promise<{ items: OutsideAidEntry[] }> {
    return withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId);
      const r = await sql<Row>`select ${COLS} from outside_aid_entries where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid
        order by from_date desc, created_at desc, id`.execute(tx);
      return { items: r.rows.map(shape) };
    });
  }

  async create(ctx: RequestCtx, countryId: string, householdId: string, b: CreateOutsideAidInput): Promise<OutsideAidEntry> {
    this.checkDates(b.fromDate, b.toDate ?? null);
    return withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId);
      const r = await sql<Row>`insert into outside_aid_entries (country_id, household_id, organisation, aid_type, amount, currency, from_date, to_date, note)
        values (${countryId}::uuid, ${householdId}::uuid, ${b.organisation}, ${b.aidType}, ${b.amount ?? null}::numeric, ${b.currency ?? null}, ${b.fromDate}::date, ${b.toDate ?? null}::date, ${b.note || null})
        returning ${COLS}`.execute(tx);
      return shape(r.rows[0]!);
    });
  }

  async update(ctx: RequestCtx, countryId: string, householdId: string, id: string, b: UpdateOutsideAidInput): Promise<OutsideAidEntry> {
    return withTx(ctx, async (tx) => {
      const cur = await sql<Row>`select ${COLS} from outside_aid_entries where id = ${id}::uuid and household_id = ${householdId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
      const c = cur.rows[0];
      if (!c) throw new NotFoundException('outside aid entry not found');
      const next = {
        organisation: b.organisation ?? c.organisation,
        aidType: b.aidType ?? c.aid_type,
        amount: b.amount === undefined ? c.amount : b.amount,
        currency: b.currency === undefined ? c.currency : b.currency,
        fromDate: b.fromDate ?? c.from_date,
        toDate: b.toDate === undefined ? c.to_date : b.toDate,
        note: b.note === undefined ? c.note : b.note || null,
      };
      this.checkDates(next.fromDate, next.toDate);
      const r = await sql<Row>`update outside_aid_entries set organisation = ${next.organisation}, aid_type = ${next.aidType}, amount = ${next.amount}::numeric,
        currency = ${next.currency}, from_date = ${next.fromDate}::date, to_date = ${next.toDate}::date, note = ${next.note}
        where id = ${id}::uuid and country_id = ${countryId}::uuid returning ${COLS}`.execute(tx);
      return shape(r.rows[0]!);
    });
  }

  async remove(ctx: RequestCtx, countryId: string, householdId: string, id: string): Promise<{ deleted: true }> {
    return withTx(ctx, async (tx) => {
      const r = await sql`delete from outside_aid_entries where id = ${id}::uuid and household_id = ${householdId}::uuid and country_id = ${countryId}::uuid returning id`.execute(tx);
      if (r.rows.length === 0) throw new NotFoundException('outside aid entry not found');
      return { deleted: true as const };
    });
  }

  private checkDates(from: string, to: string | null): void {
    if (to !== null && to < from) throw new BadRequestException({ error: 'outside_aid_dates' });
  }

  private async household(tx: Kysely<DB>, countryId: string, householdId: string): Promise<void> {
    const h = await sql`select 1 from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    if (h.rows.length === 0) throw new NotFoundException('household not found');
  }
}

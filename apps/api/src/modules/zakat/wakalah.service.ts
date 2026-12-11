import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { RecordWakalahInput, WakalahScope, WakalahTerms } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface WakalahRow {
  id: string;
  personId: string;
  signedByPersonId: string;
  onBehalfOfMinor: boolean;
  scopes: WakalahScope[];
  otherProject: string | null;
  wordingVersion: string;
  consentMethod: string;
  witnessName: string | null;
  witnessName2: string | null;
  staffUserId: string;
  validFrom: string;
  validUntil: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  createdAt: string;
}
type DbRow = {
  id: string; person_id: string; signed_by_person_id: string; on_behalf_of_minor: boolean; scopes: WakalahScope[]; other_project: string | null; wording_version: string;
  consent_method: string; witness_name: string | null; witness_name_2: string | null; staff_user_id: string; valid_from: string; valid_until: string | null;
  revoked_at: Date | null; revoked_by: string | null; revoke_reason: string | null; created_at: Date;
};
const COLS = sql`id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, other_project, wording_version, consent_method, witness_name, witness_name_2, staff_user_id,
  valid_from::text as valid_from, valid_until::text as valid_until, revoked_at, revoked_by, revoke_reason, created_at`;
const toRow = (r: DbRow): WakalahRow => ({
  id: r.id, personId: r.person_id, signedByPersonId: r.signed_by_person_id, onBehalfOfMinor: r.on_behalf_of_minor, scopes: r.scopes, otherProject: r.other_project,
  wordingVersion: r.wording_version, consentMethod: r.consent_method, witnessName: r.witness_name, witnessName2: r.witness_name_2, staffUserId: r.staff_user_id,
  validFrom: r.valid_from, validUntil: r.valid_until, revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null, revokedBy: r.revoked_by, revokeReason: r.revoke_reason,
  createdAt: r.created_at.toISOString(),
});
const day = (d: Date) => d.toISOString().slice(0, 10);
/** The one definition of "in force on a day": not revoked, started, not ended (valid_until is inclusive). */
const activeOn = (on: string): RawBuilder<boolean> =>
  sql<boolean>`(revoked_at is null and valid_from <= ${on}::date and (valid_until is null or valid_until >= ${on}::date))`;

/** One wakalah row to write. `signedByPersonId` is the principal themselves, or the guardian for a minor. */
export interface WakalahWrite extends WakalahTerms {
  countryId: string;
  personId: string;
  signedByPersonId: string;
  onBehalfOfMinor: boolean;
  wordingVersion: string;
  validFrom?: string;
}

@Injectable()
export class WakalahService {
  /** Inserts one row. Used by intake submit and by `recordFor`. */
  async record(tx: Kysely<DB>, ctx: RequestCtx, w: WakalahWrite): Promise<WakalahRow> {
    const r = await sql<DbRow>`
      insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, other_project, wording_version, consent_method,
                                          witness_name, witness_name_2, staff_user_id, valid_from, valid_until)
      values (${w.countryId}::uuid, ${w.personId}::uuid, ${w.signedByPersonId}::uuid, ${w.onBehalfOfMinor}, ${w.scopes}::text[], ${w.scopes.includes('other') ? w.otherProject ?? null : null},
              ${w.wordingVersion}, ${w.consentMethod}, ${w.witnessName ?? null}, ${w.witnessName2 ?? null}, ${ctx.userId}::uuid,
              ${w.validFrom ?? day(new Date())}::date, ${w.validUntil ?? null}::date)
      returning ${COLS}`.execute(tx);
    return toRow(r.rows[0]!);
  }

  /** The rows in force on `on` (not revoked, started, not ended). */
  async activeFor(tx: Kysely<DB>, personId: string, on: Date): Promise<WakalahRow[]> {
    const r = await sql<DbRow>`
      select ${COLS} from wakalah_authorizations
      where person_id = ${personId}::uuid and ${activeOn(day(on))}
      order by created_at, id`.execute(tx);
    return r.rows.map(toRow);
  }

  /** The union of the active scopes of each person, for the household view. */
  async activeScopesFor(tx: Kysely<DB>, personIds: string[], on: Date): Promise<Map<string, WakalahScope[]>> {
    const out = new Map<string, WakalahScope[]>();
    if (personIds.length === 0) return out;
    const r = await sql<{ person_id: string; scopes: WakalahScope[] }>`
      select w.person_id, array_agg(distinct s order by s) as scopes
      from wakalah_authorizations w, unnest(w.scopes) as s
      where w.person_id = any (${personIds}::uuid[]) and ${activeOn(day(on))}
      group by w.person_id`.execute(tx);
    for (const row of r.rows) out.set(row.person_id, row.scopes);
    return out;
  }

  /** POST /persons/:id/wakalah: the person's own row, plus one row per covered minor signed by this person as guardian. */
  async recordFor(ctx: RequestCtx, countryId: string, personId: string, input: RecordWakalahInput): Promise<WakalahRow[]> {
    return withTx(ctx, async (tx) => {
      const p = await sql<{ id: string; household_id: string; role_in_household: string; is_minor: boolean }>`
        select id, household_id, role_in_household, (dob is not null and dob > current_date - interval '18 years') as is_minor
        from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid for share`.execute(tx);
      const signer = p.rows[0];
      if (!signer) throw new NotFoundException('person not found');
      if (signer.is_minor) throw new UnprocessableEntityException({ error: 'minor_cannot_sign', message: 'a minor does not sign; their guardian signs for them' });

      const kidIds = [...new Set(input.onBehalfOf)].filter((id) => id !== personId);
      const base = { ...input, countryId, wordingVersion: input.wordingVersion };
      const rows: WakalahRow[] = [await this.record(tx, ctx, { ...base, personId, signedByPersonId: personId, onBehalfOfMinor: false })];

      if (kidIds.length) {
        const kids = await sql<{ id: string }>`
          select k.id from persons k
          where k.id = any (${kidIds}::uuid[]) and k.country_id = ${countryId}::uuid and k.household_id = ${signer.household_id}::uuid
            and k.dob is not null and k.dob > current_date - interval '18 years'
            and (${signer.role_in_household} = 'head'
                 or exists (select 1 from person_relations r where r.person_id = k.id and r.related_person_id = ${personId}::uuid and r.country_id = ${countryId}::uuid))`.execute(tx);
        const ok = new Set(kids.rows.map((k) => k.id));
        const bad = kidIds.filter((id) => !ok.has(id));
        if (bad.length) throw new UnprocessableEntityException({ error: 'not_guardian_of_minor', personIds: bad });
        for (const kid of kidIds) rows.push(await this.record(tx, ctx, { ...base, personId: kid, signedByPersonId: personId, onBehalfOfMinor: true }));
      }
      return rows;
    });
  }

  async revoke(ctx: RequestCtx, countryId: string, id: string, reason: string): Promise<WakalahRow> {
    return withTx(ctx, async (tx) => {
      const cur = await sql<{ revoked_at: Date | null }>`
        select revoked_at from wakalah_authorizations where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
      if (!cur.rows[0]) throw new NotFoundException('wakalah not found');
      if (cur.rows[0].revoked_at) throw new ConflictException('wakalah already revoked');
      const r = await sql<DbRow>`
        update wakalah_authorizations set revoked_at = now(), revoked_by = ${ctx.userId}::uuid, revoke_reason = ${reason}
        where id = ${id}::uuid and country_id = ${countryId}::uuid
        returning ${COLS}`.execute(tx);
      return toRow(r.rows[0]!);
    });
  }

  /** Every row of the person, newest first, with whether each is in force today. */
  async list(ctx: RequestCtx, countryId: string, personId: string): Promise<Array<WakalahRow & { active: boolean }>> {
    return withTx(ctx, async (tx) => {
      const p = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (!p.rows[0]) throw new NotFoundException('person not found');
      const r = await sql<DbRow & { active: boolean }>`
        select ${COLS}, ${activeOn(day(new Date()))} as active from wakalah_authorizations where person_id = ${personId}::uuid and country_id = ${countryId}::uuid order by created_at desc, id desc`.execute(tx);
      return r.rows.map((row) => ({ ...toRow(row), active: row.active }));
    });
  }
}

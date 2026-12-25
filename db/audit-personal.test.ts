import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { seedFullFamily, type FullFamily } from './full-family';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const USER = 'aaaaaaaa-0000-0000-0000-000000000001';
const MARK = 'zzmarkerzz';

/** What the log must never hold (0114): the plan's Task A1 table. */
const HIDDEN: Record<string, string[]> = {
  persons: ['name_ar', 'name_en', 'name_search', 'dob', 'gender', 'marital_status', 'id_number_enc', 'id_last4', 'id_hmac', 'details'],
  households: ['address', 'housing', 'head_sort_name', 'family_type'],
  person_relations: ['status', 'details'],
  person_contacts: ['email', 'consent'],
  phone_numbers: ['e164'],
  case_notes: ['body'],
  outside_aid_entries: ['organisation', 'aid_type', 'amount', 'note'],
  program_fit_decisions: ['reason_text', 'extra'],
  review_items: ['note', 'decision'],
  assessment_reviews: ['reason'],
  zakat_assessments: ['answers', 'change_detail'],
  wakalah_authorizations: ['witness_name', 'witness_name_2', 'other_project', 'revoke_reason'],
  distribution_recipients: ['override_note', 'denied_reason'],
  import_rows: ['household_key', 'raw', 'messages', 'parse_messages', 'id_enc', 'id_last4', 'id_hmac'],
  invitations: ['name', 'email', 'cancel_reason', 'token_hash', 'token_ciphertext'],
  outbox_messages: ['email', 'vars', 'body', 'last_error'],
  messaging_consents: ['email', 'evidence'],
  consent_exceptions: ['detail', 'resolution'],
  home_match_reviews: ['address_hash_a', 'address_hash_b', 'reasons'],
};

describe('the audit log keeps no personal text (0114)', () => {
  let db: TestDb;
  let c: pg.Client;
  let gz: string;
  let f: FullFamily;
  const q = async (t: string, p: unknown[] = []): Promise<Row[]> => (await c.query(t, p)).rows as Row[];
  const noTrace = async () => {
    expect(await q(`select table_name, action from audit_log where audit_log::text ilike '%' || $1 || '%'`, [MARK])).toEqual([]);
    for (const [table, columns] of Object.entries(HIDDEN)) {
      expect(await q(`select distinct k from audit_log, jsonb_object_keys(coalesce(before, '{}') || coalesce(after, '{}')) k where table_name = $1 and k = any($2::text[])`, [table, columns]), table).toEqual([]);
    }
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    c = new pg.Client({ connectionString: db.url });
    await c.connect();
    gz = (await q(`select id from countries where code = 'GZ'`))[0]!.id;
    await q(`insert into users (id, email, name_en) values ($1,'w@x.org','W')`, [USER]);
    await q(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager')`, [USER, gz]);
    const programId = (await q(`insert into programs (code, name_ar, name_en) values ('AUD','y','P') returning id`))[0]!.id;
    const locationId = (await q(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    f = await seedFullFamily(c, { countryId: gz, userId: USER, programId, locationId, mark: MARK });
  });
  afterAll(async () => { await c?.end(); await db?.stop(); });

  it('an insert in every table leaves an entry without the text', async () => {
    const logged = (await q(`select distinct table_name from audit_log where action = 'INSERT'`)).map((r) => r.table_name);
    expect(Object.keys(HIDDEN).filter((t) => !logged.includes(t))).toEqual([]);
    await noTrace();
  });

  it('a change names the columns and the person, not the text', async () => {
    await db.asRole('app_api', [gz], USER).transaction().execute(async (tx) => {
      await sql`update persons set name_ar = ${`${MARK} new`} where id = ${f.headId}::uuid`.execute(tx);
    });
    const log = await q(`select changed_fields, user_id from audit_log where table_name = 'persons' and action = 'UPDATE' and row_id = $1`, [f.headId]);
    expect(log).toEqual([{ changed_fields: ['name_ar', 'name_search'], user_id: USER }]);
    await q(`update case_notes set body = body || ' b' where id = $1`, [f.noteId]);
    await q(`update review_items set decision = decision || '{"x": 1}' where id = $1`, [f.reviewId]);
    await q(`update distribution_recipients set denied_reason = denied_reason || ' b' where id = $1`, [f.recipientId]);
    await q(`update invitations set name = name || ' b' where id = $1`, [f.invitationId]);
    await q(`update phone_numbers set e164 = e164 || '1' where id = $1`, [f.phoneId]);
    await noTrace();
  });

  it('a deleted row does not leave its text behind', async () => {
    await q(`delete from home_match_reviews where id = $1`, [f.matchId]);
    await q(`delete from consent_exceptions where id = $1`, [f.exceptionId]);
    for (const t of ['case_notes', 'outside_aid_entries', 'program_fit_decisions', 'import_rows']) await q(`delete from ${t} where household_id = $1`, [f.householdId]);
    await q(`delete from person_relations where person_id = $1`, [f.childId]);
    await q(`delete from person_contacts where person_id = $1`, [f.headId]);
    expect((await q(`select count(*)::int n from audit_log where action = 'DELETE'`))[0]!.n).toBeGreaterThanOrEqual(8);
    await noTrace();
  });

  it('what the log is searched by stays readable', async () => {
    const rows = await q(`select table_name, after from audit_log where row_id = any($1::text[]) and action = 'INSERT' order by table_name`, [[f.householdId, f.headId]]);
    expect(rows.map((r) => r.after)).toEqual([
      expect.objectContaining({ country_id: gz, status: 'active' }),
      expect.objectContaining({ country_id: gz, household_id: f.householdId, role_in_household: 'head' }),
    ]);
  });
});

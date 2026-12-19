import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin(url: string, text: string, params: unknown[] = []): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0053: the append-only messaging consent log and the view of what is in force. */
describe('messaging consents (0053)', () => {
  let db: TestDb;
  let gz: string, wb: string, hh: string, person: string, phone: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const event = (status: string, purposes: string[], channels: string[], at: string, over: Record<string, unknown> = {}) => {
    const v = { country_id: gz, person_id: person, phone_number_id: phone, email: null, status, purposes, channels, source: 'staff_attestation',
      wording_version: 'v1', recorded_by: U, recorded_at: at, ...over };
    const cols = Object.keys(v);
    return a(`insert into messaging_consents (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v));
  };
  const inForce = async () => (await a(`select channel, purpose, status, event_id::text e from current_messaging_consent where person_id = $1 order by channel, purpose`, [person]));

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000002') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('current_messaging_consent: a later grant for digital_id leaves an earlier application_updates grant in force', async () => {
    const [e1] = await event('granted', ['application_updates'], ['whatsapp'], '2031-01-01T10:00:00Z');
    const [e2] = await event('granted', ['digital_id'], ['whatsapp'], '2031-01-02T10:00:00Z');
    expect(await inForce()).toEqual([
      { channel: 'whatsapp', purpose: 'application_updates', status: 'granted', e: String(e1!.id) },
      { channel: 'whatsapp', purpose: 'digital_id', status: 'granted', e: String(e2!.id) },
    ]);
  });

  it('the newest event per tuple wins; a withdrawal touches only the tuples it names', async () => {
    const [w] = await event('withdrawn', ['application_updates'], ['whatsapp'], '2031-01-03T10:00:00Z');
    const rows = await inForce();
    expect(rows.find((r) => r.purpose === 'application_updates')).toMatchObject({ status: 'withdrawn', e: String(w!.id) });
    expect(rows.find((r) => r.purpose === 'digital_id')!.status).toBe('granted');
    // an older event recorded later does not override a newer one
    await event('granted', ['application_updates'], ['whatsapp'], '2031-01-01T11:00:00Z');
    expect((await inForce()).find((r) => r.purpose === 'application_updates')!.status).toBe('withdrawn');
    // a later grant restores it
    await event('granted', ['application_updates'], ['whatsapp'], '2031-01-04T10:00:00Z');
    expect((await inForce()).find((r) => r.purpose === 'application_updates')!.status).toBe('granted');
  });

  it('unnests purposes x channels', async () => {
    await event('granted', ['assistance_notifications', 'distribution_reminders'], ['whatsapp', 'sms'], '2031-02-01T10:00:00Z');
    const rows = (await inForce()).filter((r) => ['assistance_notifications', 'distribution_reminders'].includes(r.purpose));
    expect(rows).toHaveLength(4);
  });

  it('email contact points are keyed apart from phones', async () => {
    await event('granted', ['application_updates'], ['email'], '2031-02-02T10:00:00Z', { phone_number_id: null, email: 'Sara@Example.org' });
    const rows = await a(`select contact_key from current_messaging_consent where person_id = $1 and channel = 'email'`, [person]);
    expect(rows).toEqual([{ contact_key: 'e:sara@example.org' }]);
  });

  it('refuses malformed events: one contact point, matching channels, known purposes', async () => {
    await expect(event('granted', ['digital_id'], ['whatsapp'], '2031-03-01T10:00:00Z', { email: 'x@example.org' })).rejects.toMatchObject({ code: '23514' });
    await expect(event('granted', ['digital_id'], ['whatsapp'], '2031-03-01T10:00:00Z', { phone_number_id: null })).rejects.toMatchObject({ code: '23514' });
    await expect(event('granted', ['digital_id'], ['email'], '2031-03-01T10:00:00Z')).rejects.toMatchObject({ code: '23514' });
    await expect(event('granted', ['marketing'], ['whatsapp'], '2031-03-01T10:00:00Z')).rejects.toMatchObject({ code: '23514' });
    await expect(event('granted', [], ['whatsapp'], '2031-03-01T10:00:00Z')).rejects.toMatchObject({ code: '23514' });
    await expect(event('maybe', ['digital_id'], ['whatsapp'], '2031-03-01T10:00:00Z')).rejects.toMatchObject({ code: '23514' });
    await expect(event('granted', ['digital_id'], ['whatsapp'], '2031-03-01T10:00:00Z', { country_id: wb })).rejects.toMatchObject({ code: '23503' });
  });

  it('messaging_consents refuses UPDATE and DELETE for app_api', async () => {
    const [e] = await event('granted', ['digital_id'], ['sms'], '2031-04-01T10:00:00Z');
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`update messaging_consents set status = 'withdrawn' where id = ${e!.id}`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from messaging_consents where id = ${e!.id}`.execute(api)).rejects.toThrow(/permission denied/);
    // not even the owner or a superuser can change an event: the trigger refuses
    await expect(a(`update messaging_consents set status = 'withdrawn' where id = $1`, [e!.id])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`delete from messaging_consents where id = $1`, [e!.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('app_api and the worker can insert; RLS scopes staff reads to their countries', async () => {
    const api = db.asRole('app_api', [gz], U);
    await sql`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, wording_version)
      values (${gz}::uuid, ${person}::uuid, ${phone}::uuid, 'granted', '{digital_id}', '{whatsapp}', 'staff_attestation', 'v1')`.execute(api);
    const w = db.asRole('app_worker');
    await sql`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source)
      values (${gz}::uuid, ${person}::uuid, ${phone}::uuid, 'withdrawn', '{digital_id}', '{whatsapp}', 'stop_keyword')`.execute(w);
    expect((await sql<Row>`select id from messaging_consents`.execute(db.asRole('app_api', [wb], U))).rows).toHaveLength(0);
    expect((await sql<Row>`select * from current_messaging_consent`.execute(db.asRole('app_api', [wb], U))).rows).toHaveLength(0);
    expect((await sql<Row>`select * from current_messaging_consent`.execute(api)).rows.length).toBeGreaterThan(0);
  });

  it('forces RLS and attaches audit; migration batches and exceptions behave', async () => {
    const tables = ['consent_exceptions', 'consent_migration_batches', 'messaging_consents'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.map((relname) => ({ relname, rls: true, force: true, audited: true })));
    const batch = (await a(`insert into consent_migration_batches (country_id, label, cutoff_at) values ($1, 'b1', now()) returning id`, [gz]))[0]!.id;
    await event('granted', ['digital_id'], ['whatsapp'], '2031-05-01T10:00:00Z', { source: 'legacy_consent', batch_id: batch, consented_on: '2020-05-01' });
    await a(`insert into consent_exceptions (country_id, kind, batch_id, phone_number_id) values ($1, 'shared_across_households', $2, $3)`, [gz, batch, phone]);
    await expect(a(`insert into consent_exceptions (country_id, kind) values ($1, 'other')`, [gz])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into consent_exceptions (country_id, kind, status) values ($1, 'ambiguous', 'resolved')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });
});

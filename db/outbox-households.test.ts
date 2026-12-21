import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { migrateThrough } from './staged-migrate';
import { migrate } from './migrate';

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

/** 0052 (and 0055's invitation link): the outbox carries household messages. */
describe('outbox for households (0052)', () => {
  let db: TestDb;
  let gz: string, wb: string, hh: string, person: string, phone: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const OLD = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed'];
  let n = 0;
  const msg = (over: Record<string, unknown> = {}) => {
    const v = { channel: 'whatsapp', recipient_kind: 'household', purpose: 'application_received', country_id: gz, language: 'ar',
      contact_kind: 'phone', phone_number_id: phone, email: null, household_id: hh, person_id: person, invitation_id: null, status: 'queued',
      vars: '{"firstName":"Sara"}', ...over };
    const cols = Object.keys(v);
    return a(`insert into outbox_messages (idempotency_key, template, ${cols.join(',')}) values ($1, 't', ${cols.map((_, i) => `$${i + 2}`).join(',')}) returning *`,
      [`k${n++}`, ...Object.values(v)]);
  };

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0051');
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    // staff email rows from before the change, one per old status
    for (const s of OLD) {
      await a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars, status)
               values ($1, 'email', 'staff', $2, 'welcome', '{"link":"x"}', $3)`, [`old-${s}`, U, s]);
    }
    await migrate(db.url);
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000001') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('outbox status accepts every old value (existing rows unchanged) and the new ones', async () => {
    const rows = await a(`select status, household_id, purpose, recipient_kind from outbox_messages where idempotency_key like 'old-%' order by idempotency_key`);
    expect(rows.map((r) => r.status).sort()).toEqual([...OLD].sort());
    expect(rows.every((r) => r.household_id === null && r.purpose === null && r.recipient_kind === 'staff')).toBe(true);
    for (const s of ['processing', 'accepted', 'undelivered', 'suppressed', 'awaiting_investigation', ...OLD]) {
      await msg({ status: s });
    }
    await expect(msg({ status: 'lost' })).rejects.toMatchObject({ code: '23514' });
  });

  it('a household message needs its purpose, language, country and a matching contact point', async () => {
    await expect(msg({ purpose: null })).rejects.toMatchObject({ code: '23514' });
    await expect(msg({ language: null })).rejects.toMatchObject({ code: '23514' });
    await expect(msg({ phone_number_id: null })).rejects.toMatchObject({ code: '23514' });
    await expect(msg({ channel: 'email' })).rejects.toMatchObject({ code: '23514' });
    await msg({ channel: 'email', contact_kind: 'email', phone_number_id: null, email: 'a@example.org' });
    await expect(msg({ purpose: 'bogus' })).rejects.toMatchObject({ code: '23514' });
  });

  it('household variables are allowlisted; staff variables still are too', async () => {
    await expect(msg({ vars: '{"firstName":"S","zakatStatus":"eligible"}' })).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars)
      values ('bad-staff', 'email', 'staff', $1, 'welcome', '{"firstName":"x"}')`, [U])).rejects.toMatchObject({ code: '23514' });
  });

  it('a household message cannot point into another country', async () => {
    await expect(msg({ country_id: wb })).rejects.toMatchObject({ code: '23503' });
  });

  it('shape: household rows have household and person; invitation rows have an invitation and neither; staff rows none', async () => {
    await expect(msg({ household_id: null })).rejects.toMatchObject({ code: '23514' });
    await expect(msg({ person_id: null })).rejects.toMatchObject({ code: '23514' });
    const inv = (await a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at, sent_by)
      values ($1,'Guest',$2,'ar', sha256('tok'::bytea), now() + interval '30 days', $3) returning id`, [gz, phone, U]))[0]!.id;
    const [r] = await msg({ purpose: 'invitation', household_id: null, person_id: null, invitation_id: inv, vars: '{"linkRef":"invitation:11111111-1111-4111-8111-111111111111"}' });
    expect(r!.invitation_id).toBe(inv);
    await expect(msg({ invitation_id: inv })).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, invitation_id)
      values ('staff-inv', 'email', 'staff', $1, 'welcome', $2)`, [U, inv])).rejects.toMatchObject({ code: '23514' });
  });

  it('outbox_callbacks keeps one row per (sid, status)', async () => {
    await a(`insert into outbox_callbacks (sid, status) values ('SM1', 'sent')`);
    await a(`insert into outbox_callbacks (sid, status) values ('SM1', 'delivered')`);
    await expect(a(`insert into outbox_callbacks (sid, status) values ('SM1', 'sent')`)).rejects.toMatchObject({ code: '23505' });
  });

  it('a Twilio SID names one message; staff read their country household messages; the worker updates delivery columns', async () => {
    const [m1] = await msg({ provider_id: 'SMabc' });
    await expect(msg({ provider_id: 'SMabc' })).rejects.toMatchObject({ code: '23505' });
    const seen = (await sql<Row>`select id from outbox_messages where id = ${m1!.id}::uuid`.execute(db.asRole('app_api', [gz], U))).rows;
    expect(seen).toHaveLength(1);
    expect((await sql<Row>`select id from outbox_messages where id = ${m1!.id}::uuid`.execute(db.asRole('app_api', [wb], '00000000-0000-0000-0000-0000000000ee'))).rows).toHaveLength(0);
    const w = db.asRole('app_worker');
    await sql`update outbox_messages set status = 'processing', claimed_at = now(), hold_reason = null, cost_micros = 5 where id = ${m1!.id}::uuid`.execute(w);
    await expect(sql`update outbox_messages set purpose = 'invitation' where id = ${m1!.id}::uuid`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('a fallback row points at the message it replaces', async () => {
    const [m1] = await msg();
    const [f] = await msg({ channel: 'sms', fallback_of: m1!.id });
    expect(f!.fallback_of).toBe(m1!.id);
  });
});

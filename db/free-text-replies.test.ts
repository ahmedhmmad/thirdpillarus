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

/** 0077: a free-text reply row (no purpose, its body) and app.reply_window_last for the worker. */
describe('free-text replies (0077)', () => {
  let db: TestDb;
  let gz: string, hh: string, person: string, phone: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const row = (key: string, template: string, purpose: string | null, body: string | null) => a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, body)
    values ($1,'sms','household',$2,'{}'::jsonb,'queued',$3,$4,'ar','phone',$5,$6,$7,$8) returning id`, [key, template, purpose, gz, phone, hh, person, body]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000077') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('a free-text row has a body and may have no purpose; no other row may do either', async () => {
    await row('ft-ok', 'free_text', null, 'Hello');
    await expect(row('ft-nobody', 'free_text', null, null)).rejects.toMatchObject({ code: '23514' });
    await expect(row('tpl-body', 'application_received', 'application_received', 'x')).rejects.toMatchObject({ code: '23514' });
    await expect(row('tpl-nopurpose', 'application_received', null, null)).rejects.toMatchObject({ code: '23514' });
    await expect(row('ft-long', 'free_text', null, 'x'.repeat(1001))).rejects.toMatchObject({ code: '23514' });
  });

  it('app.reply_window_last: the newest household-linked reply from the number in the row country; worker only', async () => {
    const [o] = await row('ft-win', 'free_text', null, 'Hi');
    await a(`insert into inbound_messages (sid, country_id, channel, from_e164, body, household_id, person_id, received_at) values
      ('SMw1',$1,'sms','+970599000077','a',$2,$3,'2026-12-19T08:00:00Z'), ('SMw2',$1,'sms','+970599000077','b',$2,$3,'2026-12-19T09:00:00Z'),
      ('SMw3',$1,'sms','+970599000077','unlinked',null,null,'2026-12-19T10:00:00Z')`, [gz, hh, person]);
    const w = db.asRole('app_worker');
    try {
      const r = (await sql<{ at: Date }>`select app.reply_window_last(${o!.id}::uuid) as at`.execute(w)).rows[0]!;
      expect(r.at.toISOString()).toBe('2026-12-19T09:00:00.000Z');
    } finally {
      await w.destroy();
    }
    const api = db.asRole('app_api', [gz], U);
    try {
      await expect(sql`select app.reply_window_last(${o!.id}::uuid)`.execute(api)).rejects.toThrow(/permission denied/);
    } finally {
      await api.destroy();
    }
  });
});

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

/** 0076: a reminder row's internal vars, and app.reminder_state for the worker. */
describe('distribution reminders (0076)', () => {
  let db: TestDb;
  let gz: string, hh: string, person: string, phone: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const internal = { distributionId: '00000000-0000-0000-0000-0000000000d1', recipientId: '00000000-0000-0000-0000-0000000000a1', scheduleVersion: '1', reminderDate: '2099-03-08' };
  const row = (key: string, purpose: string, vars: object) => a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
    values ($1,'whatsapp','household','t',$2::jsonb,'queued',$3,$4,'ar','phone',$5,$6,$7) returning id`, [key, JSON.stringify(vars), purpose, gz, phone, hh, person]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000076') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('the four internal keys are allowed on reminder rows only; anything else is still refused', async () => {
    await row('r-ok', 'distribution_reminder', { ...internal, linkRef: `digital:${internal.distributionId}` });
    await expect(row('r-other', 'not_approved', internal)).rejects.toMatchObject({ code: '23514' });
    await expect(row('r-extra', 'distribution_reminder', { ...internal, amount: '5' })).rejects.toMatchObject({ code: '23514' });
  });

  it('app.reminder_state returns nothing for another purpose', async () => {
    const [o] = await row('r-plain', 'not_approved', {});
    expect(await a(`select * from app.reminder_state($1, now())`, [o!.id])).toEqual([]);
  });

  it('only the worker role may call app.reminder_state', async () => {
    const [o] = await row('r-role', 'distribution_reminder', internal);
    const w = db.asRole('app_worker');
    try {
      const r = (await sql<Row>`select needed from app.reminder_state(${o!.id}::uuid, now())`.execute(w)).rows;
      expect(r).toEqual([{ needed: false }]); // the distribution does not exist: not needed
    } finally {
      await w.destroy();
    }
    const api = db.asRole('app_api', [gz], U);
    try {
      await expect(sql`select * from app.reminder_state(${o!.id}::uuid, now())`.execute(api)).rejects.toThrow(/permission denied/);
    } finally {
      await api.destroy();
    }
  });
});

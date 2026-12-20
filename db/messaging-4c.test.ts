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

/** 0070: Phase 4c message types (reminder timings and repeat) and the distribution schedule version. */
describe('messaging 4c (0070)', () => {
  let db: TestDb;
  let gz: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0069');
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    await a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars, status)
             values ('before-0070', 'email', 'staff', $1, 'welcome', '{"link":"x"}', 'queued')`, [U]);
    await a(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1, 'application_received', false, 'one_hour')`, [gz]);
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('an existing outbox row and type setting survive the migration', async () => {
    expect(await a(`select idempotency_key, status, template from outbox_messages where idempotency_key = 'before-0070'`))
      .toEqual([{ idempotency_key: 'before-0070', status: 'queued', template: 'welcome' }]);
    expect(await a(`select enabled, timing, repeat from messaging_type_settings where country_id = $1`, [gz]))
      .toEqual([{ enabled: false, timing: 'one_hour', repeat: 'none' }]);
  });

  it('timing takes the reminder values; repeat takes none, day, late', async () => {
    for (const t of ['d7', 'd3', 'd2', 'd1']) {
      await a(`insert into messaging_type_settings (country_id, purpose, timing) values ($1, 'distribution_reminder', $2)
               on conflict (country_id, purpose) do update set timing = excluded.timing`, [gz, t]);
    }
    for (const r of ['none', 'day', 'late']) await a(`update messaging_type_settings set repeat = $2 where country_id = $1 and purpose = 'distribution_reminder'`, [gz, r]);
    await expect(a(`update messaging_type_settings set timing = 'd5' where country_id = $1`, [gz])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`update messaging_type_settings set repeat = 'weekly' where country_id = $1`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('app_api may cancel only a queued household row of its own country, and only to suppressed', async () => {
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    const phone = (await a(`insert into phone_numbers (e164) values ('+970599000070') returning id`))[0]!.id;
    const row = async (key: string, status: string) => a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
      values ($1,'whatsapp','household','t','{}',$2,'not_approved',$3,'ar','phone',$4,$5,$6)`, [key, status, gz, phone, hh, person]);
    await row('c-queued', 'queued');
    await row('c-processing', 'processing');
    const asApi = async (country: string, text: string) => {
      const k = db.asRole('app_api', [country], U);
      try {
        return Number((await sql.raw(text).execute(k)).numAffectedRows ?? 0);
      } finally {
        await k.destroy();
      }
    };
    const other = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    expect(await asApi(other, `update outbox_messages set status = 'suppressed' where idempotency_key like 'c-%'`)).toBe(0);
    expect(await asApi(gz, `update outbox_messages set status = 'suppressed', suppress_reason = 'decision_undone' where idempotency_key like 'c-%'`)).toBe(1);
    expect((await a(`select idempotency_key k, status from outbox_messages where idempotency_key like 'c-%' order by 1`)).map((r) => `${r.k}:${r.status}`))
      .toEqual(['c-processing:processing', 'c-queued:suppressed']);
  });

  it('distributions carry schedule_version, 1 by default', async () => {
    expect(await a(`select data_type, is_nullable, column_default from information_schema.columns where table_name = 'distributions' and column_name = 'schedule_version'`))
      .toEqual([{ data_type: 'integer', is_nullable: 'NO', column_default: '1' }]);
  });
});

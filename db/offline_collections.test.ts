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

/** 0049: offline collections, their evidence columns, and sync batches. */
describe('offline collections (0049)', () => {
  let db: TestDb;
  let gz: string, program: string, loc: string, owner: string, sender: string, stranger: string, device: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const as = (userId: string) => db.asRole('app_api', [gz], userId);
  const user = async (name: string, deactivated = false) =>
    (await a(`insert into users (email, name_en, deactivated_at) values ($1, $2, ${deactivated ? 'now()' : 'null'}) returning id`, [`${name}@example.org`, name]))[0]!.id as string;

  async function setup() {
    const d = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning id`, [gz, `O-${Math.random().toString(36).slice(2, 10)}`, program, loc]))[0]!;
    const item = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',100) returning id`, [d.id]))[0]!.id as string;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning *`, [gz, d.id, hh]))[0]!;
    return { d, hh, p, rec, item };
  }
  const insert = (s: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      id: crypto.randomUUID(), country_id: gz, distribution_id: s.d.id, recipient_id: s.rec.id, household_id: s.hh, station_id: s.rec.station_id,
      method: 'scan', mode: 'offline', staff_user_id: owner, device_time: '2031-01-10T10:00:00Z', late: false, collected_by_person_id: s.p, ...over,
    };
    const cols = Object.keys(v);
    return a(`insert into collection_events (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v));
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('OFF','y','Offline') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    owner = await user('owner');
    sender = await user('sender');
    stranger = await user('stranger');
    // the owner works in Gaza, the sender manages Gaza: the sender may then read who owns the owner's phone
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker'), ($3,$2,'country_manager')`, [owner, gz, sender]);
    device = '00000000-0000-4000-8000-0000000000c1';
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0')`, [device, owner]);
  }, 120_000);
  afterAll(() => db?.stop());

  it('stores an offline collection with its evidence, and keeps the defaults of an online one', async () => {
    const s = await setup();
    const [off] = await insert(s, { receipt: 'thumbprint', token_hash: 'a'.repeat(64), phone_eligibility_id: crypto.randomUUID(), clock_gap: true, batch_id: crypto.randomUUID(), device_id: device });
    expect(off).toMatchObject({ mode: 'offline', receipt: 'thumbprint', clock_gap: true });
    const s2 = await setup();
    const [on] = await insert(s2, { mode: 'online' });
    expect(on).toMatchObject({ mode: 'online', receipt: null, token_hash: null, clock_gap: false, batch_id: null });
  });

  it('refuses an unknown mode, receipt or a token hash that is not a lowercase SHA-256', async () => {
    const s = await setup();
    await expect(insert(s, { mode: 'hub' })).rejects.toMatchObject({ code: '23514' });
    await expect(insert(s, { receipt: 'verbal' })).rejects.toMatchObject({ code: '23514' });
    await expect(insert(s, { token_hash: 'ABC' })).rejects.toMatchObject({ code: '23514' });
  });

  it('still allows one accepted collection per recipient, offline or not', async () => {
    const s = await setup();
    await insert(s);
    await expect(insert(s, { mode: 'online' })).rejects.toMatchObject({ code: '23505' });
    await insert(s, { duplicate: true, override_reason: 'offline_conflict' });
  });

  describe('sync batches', () => {
    it('is written once and visible only to the sender', async () => {
      const id = crypto.randomUUID();
      await sql`insert into sync_batches (id, device_id, item_count) values (${id}::uuid, ${device}::uuid, 2)`.execute(as(sender));
      await expect(sql`insert into sync_batches (id, device_id, item_count) values (${id}::uuid, ${device}::uuid, 2)`.execute(as(sender))).rejects.toMatchObject({ code: '23505' });
      expect((await sql`select * from sync_batches where id = ${id}::uuid`.execute(as(stranger))).rows).toHaveLength(0);
      expect((await sql`select * from sync_batches where id = ${id}::uuid`.execute(as(sender))).rows).toHaveLength(1);
    });

    it('cannot be changed or removed by app_api, and cannot be written for someone else', async () => {
      const id = crypto.randomUUID();
      await sql`insert into sync_batches (id, device_id, item_count) values (${id}::uuid, ${device}::uuid, 1)`.execute(as(sender));
      await expect(sql`update sync_batches set item_count = 9`.execute(as(sender))).rejects.toThrow(/permission denied/);
      await expect(sql`delete from sync_batches`.execute(as(sender))).rejects.toThrow(/permission denied/);
      await expect(sql`insert into sync_batches (id, device_id, user_id, item_count) values (gen_random_uuid(), ${device}::uuid, ${owner}::uuid, 1)`.execute(as(sender))).rejects.toThrow(/row-level security/);
    });
  });

  it('tells the sync who owns a phone, whether it is revoked and whether the owner is deactivated', async () => {
    const q = (d: string) => sql<Row>`select * from app.field_sync_device(${d}::uuid)`.execute(as(sender)).then((r) => r.rows);
    expect(await q(device)).toEqual([{ owner_id: owner, owner_name: 'owner', revoked: false, owner_deactivated: false }]);
    const gone = await user('gone', true);
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [gone, gz]);
    const d2 = '00000000-0000-4000-8000-0000000000c2';
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version, revoked_at, revoked_by, revoke_reason) values ($1,$2,'android','m','14','1.0.0', now(), $3, 'lost')`, [d2, gone, owner]);
    expect(await q(d2)).toEqual([{ owner_id: gone, owner_name: 'gone', revoked: true, owner_deactivated: true }]);
    expect(await q('00000000-0000-4000-8000-0000000000ff')).toEqual([]);
  });

  it('tells nothing about a phone to someone who is neither its owner nor allowed to manage its owner: no name, no row', async () => {
    const q = (as_: string, d: string) => sql<Row>`select * from app.field_sync_device(${d}::uuid)`.execute(as(as_)).then((r) => r.rows);
    // a stranger with no role at all, and a colleague with the same role as the owner (a case worker manages nobody)
    expect(await q(stranger, device)).toEqual([]);
    const colleague = await user('colleague');
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [colleague, gz]);
    expect(await q(colleague, device)).toEqual([]);
    // a Country Manager of another country (no country shared with the owner)
    const eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    const foreign = await user('foreign');
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager')`, [foreign, eg]);
    expect(await q(foreign, device)).toEqual([]);
    // the owner reads their own phone, and nobody reads without a session
    expect(await q(owner, device)).toHaveLength(1);
    expect((await sql<Row>`select * from app.field_sync_device(${device}::uuid)`.execute(db.asRole('app_api', [gz])).then((r) => r.rows))).toEqual([]);
  });

  describe('the author of an event', () => {
    const event = (collection: string, s: Awaited<ReturnType<typeof setup>>, item: string) => sql<Row>`
      insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source,
        event_date, source, distribution_id, collection_id, distribution_item_id, flag_pending_rate, usd_per_unit, usd_amount_minor)
      select ${gz}::uuid, ${s.hh}::uuid, ${s.p}::uuid, ${s.p}::uuid, ${program}::uuid, 'monthly_cash', 'cash', 100, 'USD', 'sadaqah', 'pool',
        '2031-01-10', 'distribution', ${s.d.id}::uuid, ${collection}::uuid, ${item}::uuid, false, 1, 100
      returning created_by`.execute(as(sender)).then((r) => r.rows[0]!.created_by as string);

    it('is the staff member of a collection that arrived in a batch the session user sent, and the session user otherwise', async () => {
      const s = await setup();
      const batch = crypto.randomUUID();
      await sql`insert into sync_batches (id, device_id, item_count) values (${batch}::uuid, ${device}::uuid, 1)`.execute(as(sender));
      const [c] = await insert(s, { batch_id: batch, staff_user_id: owner });
      expect(await event(c!.id, s, s.item)).toBe(owner);
      // a collection of someone else's batch, or of no batch, does not change the author
      const s2 = await setup();
      const [c2] = await insert(s2, { batch_id: crypto.randomUUID(), staff_user_id: owner });
      expect(await event(c2!.id, s2, s2.item)).toBe(sender);
    });
  });
});

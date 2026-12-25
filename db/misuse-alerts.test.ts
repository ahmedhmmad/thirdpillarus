import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { MisuseSettingsSchema } from '@bms/shared';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const uid = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;

/** 0116: the limits, the alerts, whom they reach, and who may read and review them. */
describe('misuse alerts (0116)', () => {
  let db: TestDb;
  let conn: pg.Client;
  let gz: string, eg: string;
  const U = uid(1); // the person watched: a Case Worker
  const CM = uid(2);
  const [A1, A2, GONE] = [uid(3), uid(4), uid(5)]; // System Admins, the last one deactivated
  const families: string[] = [];
  const NOW = '2026-11-10T12:30:00Z'; // 14:30 in Gaza and Cairo

  const a = async (text: string, params: unknown[] = []): Promise<Row[]> => (await conn.query(text, params)).rows;
  const min = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
  /** n different families opened at this moment. */
  const opens = (n: number, at: string, o: { user?: string; country?: string; skip?: number } = {}) => a(
    `insert into record_opens (user_id, household_id, country_id, hour, opened_at)
     select $1, f, $2, date_trunc('hour', $3::timestamptz, 'UTC'), $3 from unnest($4::uuid[]) f`,
    [o.user ?? U, o.country ?? gz, at, families.slice(o.skip ?? 0, (o.skip ?? 0) + n)]);
  const log = (n: number, action: string, context: object, at: string, user = U) => a(
    `insert into audit_log (at, action, kind, user_id, context) select $1, $2, 'business', $3, $4::jsonb from generate_series(1, $5::int)`, [at, action, user, JSON.stringify(context), n]);
  const ids = async (n: number, at: string, user = U) => {
    for (let i = 0; i < n; i += 1) await log(1, 'id_decrypt', { personId: uid(100 + i), countryId: gz }, at, user);
  };
  const pdf = (n: number, at = NOW, countryIds = [gz]) => log(n, 'export_requested', { exportId: uid(9), kind: 'dashboard', countryIds }, at);
  const check = async (now = NOW) => (await sql<{ alert_id: string; recipient: string }>`select * from app.misuse_check(${now}::timestamptz)`.execute(db.asRole('app_worker'))).rows;
  const alerts = () => a(`select country_id, user_id, signal, count, limit_value from misuse_alerts order by created_at, signal, country_id`);
  const signals = async () => (await alerts()).map((r) => [r.signal, r.count]);
  const settings = (patch: object, country = gz) => a(`update countries set settings = $2 where id = $1`, [country, JSON.stringify(patch)]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    conn = new pg.Client({ connectionString: db.url });
    await conn.connect();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    for (const [id, role] of [[U, 'case_worker'], [CM, 'country_manager'], [A1, 'system_admin'], [A2, 'system_admin'], [GONE, 'system_admin']] as const) {
      await a(`insert into users (id, email, name_en, name_ar, locale) values ($1, $2, $3, $4, $5)`, [id, `${id}@example.org`, `Name ${id.slice(-2)}`, `اسم ${id.slice(-2)}`, id === A2 ? 'ar' : 'en']);
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, $3)`, [id, gz, role]);
    }
    await a(`update users set deactivated_at = now() where id = $1`, [GONE]);
    for (const r of await a(`insert into households (country_id, status, intake_source, preferred_language, ref_code) select $1, 'active', 'staff', 'ar', 'TP-GZ-M' || g from generate_series(1, 90) g returning id`, [gz])) families.push(r.id);
    await a(`update countries set settings = '{}'`);
  });
  afterAll(async () => {
    await conn?.end();
    await db?.stop();
  });
  afterEach(async () => {
    await a(`delete from record_opens`);
    await a(`delete from misuse_alerts`);
    await a(`delete from staff_notifications`);
    await a(`delete from outbox_messages`);
    await a(`update countries set settings = '{}'`);
    // the audit log is add-only for everyone; a test database's superuser may step around the trigger
    await a(`alter table audit_log disable trigger all`);
    await a(`delete from audit_log`);
    await a(`alter table audit_log enable trigger all`);
  });

  it('the defaults are those of the shared schema, also for a value that cannot be used', async () => {
    const d = MisuseSettingsSchema.parse({});
    const want = [{ opens: d.alertOpensPerHour, exports: d.alertExportsPerDay, export_rows: d.alertExportRowsPerDay, ids: d.alertIdsPerDay, off_hours: d.alertOffHours, work_start: `${d.workStart}:00`, work_end: `${d.workEnd}:00` }];
    const read = (s: object | null) => a(`select * from app.misuse_settings($1::jsonb)`, [s && JSON.stringify(s)]);
    expect(await read(null)).toEqual(want);
    expect(await read({})).toEqual(want);
    expect(await read({ alertOpensPerHour: 0, alertExportsPerDay: 'x', alertExportRowsPerDay: -1, alertIdsPerDay: 1.5, alertOffHours: null, workStart: '25:00', workEnd: 7 })).toEqual(want);
    expect(await read({ workStart: '08:00', workEnd: '08:00' })).toEqual(want);
    expect((await read({ alertOpensPerHour: 5, workEnd: '20:30' }))[0]).toMatchObject({ opens: 5, exports: 20, work_end: '20:30:00' });
  });

  it('families opened in an hour: 60 is no alert, 61 is one', async () => {
    await opens(60, NOW);
    expect(await check()).toEqual([]);
    await opens(1, NOW, { skip: 60 });
    await check();
    expect(await alerts()).toEqual([{ country_id: gz, user_id: U, signal: 'opens', count: 61, limit_value: 60 }]);
    expect(await a(`select window_from, window_to from misuse_alerts`)).toEqual([{ window_from: new Date('2026-11-10T12:00:00Z'), window_to: new Date('2026-11-10T13:00:00Z') }]);
  });

  it('60 in one hour and 30 in the next is no alert', async () => {
    await opens(60, '2026-11-10T11:50:00Z');
    await opens(30, NOW, { skip: 60 });
    expect(await check()).toEqual([]);
  });

  it('exports: 20 is no alert; one CSV more, a statement or a list, makes 21', async () => {
    await pdf(20);
    expect(await check()).toEqual([]);
    await log(1, 'statement_exported', { personId: uid(200), countryId: gz }, NOW);
    await check();
    expect(await signals()).toEqual([['exports', 21]]);
  });

  it('families in CSV files: 500 is no alert, one file of 501 is; a member list counts too', async () => {
    await log(1, 'households_exported', { countryIds: [gz], rows: 300 }, NOW);
    await log(1, 'program_members_exported', { countryId: gz, rows: 200 }, NOW);
    expect(await check()).toEqual([]);
    await log(1, 'households_exported', { countryIds: [eg], rows: 501 }, NOW);
    await check();
    expect(await alerts()).toEqual([{ country_id: eg, user_id: U, signal: 'export_rows', count: 501, limit_value: 500 }]);
  });

  it('a file covering two countries counts in both, with all its rows', async () => {
    await log(1, 'households_exported', { countryIds: [gz, eg], rows: 501 }, NOW);
    await check();
    expect((await alerts()).map((r) => [r.country_id, r.signal, r.count]).sort()).toEqual([[gz, 'export_rows', 501], [eg, 'export_rows', 501]].sort());
  });

  it('ID numbers shown: 10 people is no alert, 11 is; the same person again does not count', async () => {
    await ids(10, NOW);
    await ids(10, NOW);
    expect(await check()).toEqual([]);
    await ids(11, NOW);
    await check();
    expect(await signals()).toEqual([['ids', 11]]);
  });

  it('downloads, printed sheets and other entries do not count', async () => {
    await log(30, 'export_downloaded', { exportId: uid(9), countryIds: [gz] }, NOW);
    await log(30, 'sheet_printed', { distributionId: uid(9), countryId: gz, count: 600 }, NOW);
    expect(await check()).toEqual([]);
  });

  it('still over 15 minutes later: no second alert; still over 24 hours later: a new one', async () => {
    await opens(61, NOW);
    await pdf(21);
    expect((await check()).length).toBeGreaterThan(0);
    expect(await check(min(NOW, 15))).toEqual([]);
    // another busy hour the same day, and more exports
    await opens(61, min(NOW, 120));
    await pdf(21, min(NOW, 23 * 60 + 40));
    expect(await check(min(NOW, 125))).toEqual([]);
    expect(await check(min(NOW, 23 * 60 + 45))).toEqual([]);
    await opens(61, min(NOW, 24 * 60));
    await check(min(NOW, 24 * 60));
    expect((await signals()).map((s) => s[0])).toEqual(['exports', 'opens', 'exports', 'opens']);
  });

  it('the job was stopped: an hour that ended meanwhile is still checked', async () => {
    await opens(61, '2026-11-10T09:10:00Z');
    await check();
    expect(await signals()).toEqual([['opens', 61]]);
    expect(await check(min(NOW, 15))).toEqual([]);
  });

  describe('unusual hours', () => {
    const MORNING = '2026-11-11T05:00:00Z';
    it('4 is no alert, 5 is: families, exports and ID numbers together, over midnight', async () => {
      await opens(2, '2026-11-10T20:30:00Z'); // 22:30
      await opens(2, '2026-11-10T21:30:00Z'); // the same two again: still two families
      await ids(1, '2026-11-10T23:00:00Z'); // 01:00
      await pdf(1, '2026-11-11T03:30:00Z'); // 05:30
      expect(await check(MORNING)).toEqual([]);
      await log(1, 'statement_exported', { personId: uid(200), countryId: gz }, '2026-11-11T03:40:00Z');
      await check(MORNING);
      expect(await alerts()).toEqual([{ country_id: gz, user_id: U, signal: 'off_hours', count: 5, limit_value: 5 }]);
      expect(await a(`select window_from, window_to from misuse_alerts`)).toEqual([{ window_from: new Date('2026-11-10T20:00:00Z'), window_to: new Date('2026-11-11T04:00:00Z') }]);
    });

    // [what, the 5th moment in UTC, alert?]; the other four are at 02:00 local
    it.each([
      ['21:59 is normal', '2026-11-10T19:59:59Z', false], ['22:00 is not', '2026-11-10T20:00:00Z', true],
      ['05:59 is not', '2026-11-11T03:59:59Z', true], ['06:00 is normal', '2026-11-11T04:00:00Z', false],
    ] as const)('%s', async (_what, fifth, alert) => {
      for (let i = 0; i < 4; i += 1) await log(1, 'statement_exported', { personId: uid(200), countryId: gz }, '2026-11-11T00:00:00Z');
      await log(1, 'statement_exported', { personId: uid(200), countryId: gz }, fifth);
      await check(MORNING);
      expect(await signals()).toEqual(alert ? [['off_hours', 5]] : []);
    });

    // Egypt: summer time starts on the night of 24 April 2026 (22:00 is 20:00Z, 06:00 is 03:00Z) and ends on 29 October (19:00Z, 04:00Z)
    it.each([
      ['spring, before 22:00', '2026-04-23T19:59:59Z', false], ['spring, 22:00', '2026-04-23T20:00:00Z', true],
      ['spring, 05:59', '2026-04-24T02:59:59Z', true], ['spring, 06:00', '2026-04-24T03:00:00Z', false],
      ['autumn, before 22:00', '2026-10-29T18:59:59Z', false], ['autumn, 22:00', '2026-10-29T19:00:00Z', true],
      ['autumn, 05:59', '2026-10-30T03:59:59Z', true], ['autumn, 06:00', '2026-10-30T04:00:00Z', false],
    ] as const)('when the clocks change (%s)', async (_what, fifth, alert) => {
      const night = `${fifth.startsWith('2026-04') ? '2026-04-24' : '2026-10-30'}T01:00:00Z`;
      for (let i = 0; i < 4; i += 1) await log(1, 'statement_exported', { personId: uid(200), countryId: eg }, night);
      await log(1, 'statement_exported', { personId: uid(200), countryId: eg }, fifth);
      await check(`${night.slice(0, 11)}05:00:00Z`);
      expect(await signals()).toEqual(alert ? [['off_hours', 5]] : []);
    });

    it('once per night, and again the next night', async () => {
      await opens(5, '2026-11-10T21:10:00Z');
      await check('2026-11-10T21:15:00Z');
      await opens(5, '2026-11-11T02:10:00Z', { skip: 5 });
      expect(await check(MORNING)).toEqual([]);
      await opens(5, '2026-11-11T20:01:00Z');
      await check('2026-11-11T20:15:00Z');
      expect(await signals()).toEqual([['off_hours', 5], ['off_hours', 5]]);
    });

    it('a country working through the night has its unusual hours in the day', async () => {
      await settings({ workStart: '20:00', workEnd: '04:00' });
      await opens(5, '2026-11-10T21:10:00Z'); // 23:10
      expect(await check('2026-11-10T21:15:00Z')).toEqual([]);
      await opens(5, '2026-11-11T10:00:00Z'); // 12:00
      await check('2026-11-11T10:15:00Z');
      expect(await signals()).toEqual([['off_hours', 5]]);
    });

    it('leaves System Admins out, but still counts the families they open', async () => {
      await opens(61, '2026-11-11T01:00:00Z', { user: A1 }); // 03:00
      await check(MORNING);
      expect(await signals()).toEqual([['opens', 61]]);
    });
  });

  it('tells every other active System Admin once, with the staff member, the signal and the count only', async () => {
    await opens(61, NOW);
    await opens(61, NOW, { user: A1 });
    const told = await check();
    const byAlert = await a(`select id, user_id from misuse_alerts`);
    const about = (user: string) => byAlert.find((r) => r.user_id === user)!.id;
    expect(told.map((t) => [t.alert_id, t.recipient]).sort()).toEqual([[about(U), A1], [about(U), A2], [about(A1), A2]].sort());
    const notices = await a(`select user_id, country_id, payload from staff_notifications where kind = 'misuse_alert'`);
    expect(notices).toHaveLength(3);
    expect(notices.find((n) => n.user_id === A1)).toEqual({ user_id: A1, country_id: gz, payload: { userId: U, signal: 'opens', count: 61, alertId: about(U) } });
  });

  it('a changed limit applies at the next run', async () => {
    await opens(30, NOW);
    expect(await check()).toEqual([]);
    await settings({ alertOpensPerHour: 29 });
    await check(min(NOW, 15));
    expect(await alerts()).toEqual([{ country_id: gz, user_id: U, signal: 'opens', count: 30, limit_value: 29 }]);
  });

  it('the email names the staff member in the reader\'s language, never goes to the person it is about, and is queued once', async () => {
    await opens(61, NOW);
    await check();
    const alert = (await a(`select id from misuse_alerts`))[0]!.id;
    const queue = async (to: string) => (await sql<{ id: string | null }>`select app.queue_misuse_email(${alert}, ${to}, 'https://app.example/audit') as id`.execute(db.asRole('app_worker'))).rows[0]!.id;
    expect(await queue(A1)).toEqual(expect.any(String));
    expect(await queue(A2)).toEqual(expect.any(String));
    expect(await queue(A1)).toBeNull();
    expect(await queue(U)).toBeNull();
    const mails = await a(`select recipient_user_id, template, vars from outbox_messages`);
    expect(mails).toHaveLength(2);
    expect(mails).toEqual(expect.arrayContaining([
      { recipient_user_id: A1, template: 'misuse_alert', vars: { link: 'https://app.example/audit', actorName: 'Name 01' } },
      { recipient_user_id: A2, template: 'misuse_alert', vars: { link: 'https://app.example/audit', actorName: 'اسم 01' } },
    ]));
  });

  it('openings older than 90 days are deleted, newer ones stay', async () => {
    await opens(2, '2026-08-01T10:00:00Z');
    await opens(1, NOW);
    expect((await sql<{ n: number }>`select app.record_opens_purge(${NOW}::timestamptz) as n`.execute(db.asRole('app_worker'))).rows[0]!.n).toBe(2);
    expect(await a(`select 1 from record_opens`)).toHaveLength(1);
  });

  describe('who may read and review', () => {
    const as = async (user: string, text: string, params: unknown[] = []): Promise<Row[]> => {
      await a('begin');
      try {
        await a(`select set_config('app.user_id', $1, true), set_config('app.country_ids', $2, true)`, [user, `${gz},${eg}`]);
        await a('set local role app_api');
        const rows = await a(text, params);
        await a('commit');
        return rows;
      } catch (e) {
        await a('rollback');
        throw e;
      }
    };
    const review = `update misuse_alerts set reviewed_at = now(), reviewed_by = $1, note = 'n' returning id`;

    it('a System Admin only, and only what is behind an alert they may read', async () => {
      await opens(61, NOW);
      await check();
      const id = (await a(`select id from misuse_alerts`))[0]!.id;
      expect(await as(CM, `select 1 from misuse_alerts`)).toEqual([]);
      expect(await as(U, `select 1 from misuse_alerts`)).toEqual([]);
      expect(await as(A1, `select 1 from misuse_alerts`)).toHaveLength(1);
      expect(await as(CM, `select * from app.misuse_alert_events($1)`, [id])).toEqual([]);
      const events = await as(A1, `select * from app.misuse_alert_events($1)`, [id]);
      expect(events).toHaveLength(61);
      expect(events[0]).toEqual({ at: new Date(NOW), kind: 'open', ref_code: expect.stringMatching(/^TP-GZ-M/), file_rows: null });
    });

    it('nobody reviews an alert about themselves, writes as someone else, or reviews twice', async () => {
      await opens(61, NOW, { user: A1 });
      await check();
      expect(await as(A1, review, [A1])).toEqual([]);
      expect(await as(CM, review, [CM])).toEqual([]);
      await expect(as(A2, review, [CM])).rejects.toThrow(/row-level security/);
      expect(await as(A2, review, [A2])).toHaveLength(1);
      expect(await as(A2, review, [A2])).toEqual([]);
      await expect(as(A2, `update misuse_alerts set count = 1`)).rejects.toThrow(/permission denied/);
      await expect(as(A2, `delete from misuse_alerts`)).rejects.toThrow(/permission denied/);
      await expect(as(A2, `insert into misuse_alerts select * from misuse_alerts`)).rejects.toThrow(/permission denied/);
      await expect(as(A2, `select * from app.misuse_check(now())`)).rejects.toThrow(/permission denied/);
    });

    it('the audit log records the alert and its review without the note, and hides both from a Country Manager', async () => {
      await opens(61, NOW);
      await check();
      await as(A1, review, [A1]);
      const rows = await a(`select action, after from audit_log where table_name = 'misuse_alerts' order by id`);
      expect(rows.map((r) => r.action)).toEqual(['INSERT', 'UPDATE']);
      expect(rows[1]!.after).not.toHaveProperty('note');
      const read = (all: boolean) => a(`select table_name, after from app.audit_read($1, array[$2]::uuid[], null, 200)`, [all, gz]);
      const about = (x: Row[]) => x.filter((r) => r.table_name === 'misuse_alerts' || r.after?.kind === 'misuse_alert').length;
      expect(about(await read(true))).toBe(4); // two alert rows, two notices
      expect(about(await read(false))).toBe(0);
    });
  });
});

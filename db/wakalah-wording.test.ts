import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { WAKALAH_TEXT_FIELDS } from '@bms/shared';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

const REVIEWER = 'aaaaaaaa-0000-0000-0000-000000000001';
const WORKER = 'aaaaaaaa-0000-0000-0000-000000000002';
const text = (mark: string) => JSON.stringify({
  statement: `S ${mark}`, introSelf: `I, {name}, ${mark}`, introGuardian: `I, {name}, and my children ${mark}`,
  orphan: 'o', rent: 'r', school: 's', other: 'project {project}', outro: 'end',
});

describe('wakalah wordings', () => {
  let db: TestDb;
  let gz: string;
  const as = (user: string) => db.asRole('app_api', [gz], user);
  const draft = (user: string, by = user) => sql`insert into wakalah_wordings (text_en, text_ar, edited_by) values (${text('a')}::jsonb, ${text('b')}::jsonb, ${by}::uuid)`.execute(as(user));
  const approve = (user: string, label: string, by = user) =>
    sql`update wakalah_wordings set label = ${label}, in_use_from = '2020-01-01', approved_by = ${by}::uuid, approved_at = '2020-01-01', reference = 'Fatwa 1' where in_use_from is null`.execute(as(user));

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin<Row>(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    await admin(db.url, `insert into users (id, email, name_en) values ($1,'r@x.org','R'), ($2,'w@x.org','W')`, [REVIEWER, WORKER]);
    await admin(db.url, `insert into user_country_roles (user_id, country_id, role) values ($1,$3,'sharia_reviewer'), ($2,$3,'case_worker')`, [REVIEWER, WORKER, gz]);
  });
  afterAll(() => db?.stop());

  it('starts with the wording the forms used, v0.1, in use and honestly not approved', async () => {
    const rows = await admin<Row>(db.url, `select label, in_use_from = '-infinity' as always, approved_by, approved_at, reference, edited_by, text_en, text_ar from wakalah_wordings`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'v0.1', always: true, approved_by: null, approved_at: null, reference: null, edited_by: null });
    for (const t of [rows[0]!.text_en, rows[0]!.text_ar]) expect(Object.keys(t).sort()).toEqual([...WAKALAH_TEXT_FIELDS].sort());
    expect(rows[0]!.text_en.statement).toMatch(/^I appoint Third Pillar as my authorized agent/);
    expect(rows[0]!.text_ar.introGuardian).toContain('ووليّاً على أبنائي القُصّر');
  });

  it('refuses a text with a missing, blank or unknown field, or without its placeholder', async () => {
    const ins = (en: object) => admin(db.url, `insert into wakalah_wordings (text_en, text_ar) values ($1, $2)`, [JSON.stringify(en), text('x')]);
    const good = JSON.parse(text('x')) as Record<string, string>;
    const without = { ...good };
    delete without.outro;
    for (const bad of [without, { ...good, outro: '  ' }, { ...good, extra: 'x' }, { ...good, introSelf: 'no name' }, { ...good, other: 'no project' }, []]) {
      await expect(ins(bad)).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('only a holder of zakat_settings writes, only in their own name, and there is one draft at most', async () => {
    await expect(draft(WORKER)).rejects.toMatchObject({ code: '42501' });
    await expect(draft(REVIEWER, WORKER)).rejects.toMatchObject({ code: '42501' });
    await draft(REVIEWER);
    await expect(draft(REVIEWER)).rejects.toMatchObject({ code: '23505' });
    expect((await sql`select 1 from wakalah_wordings`.execute(as(WORKER))).rows).toHaveLength(2); // every staff session reads
    expect(Number((await approve(WORKER, 'v1.0')).numAffectedRows)).toBe(0);
    for (const role of ['app_worker', 'app_public'] as const) await expect(sql`select 1 from wakalah_wordings`.execute(db.asRole(role, [gz]))).rejects.toMatchObject({ code: '42501' });
  });

  it('a draft never carries an approval, also not one written with the draft', async () => {
    await expect(sql`update wakalah_wordings set approved_by = ${REVIEWER}::uuid, approved_at = now(), reference = 'F' where in_use_from is null`.execute(as(REVIEWER))).rejects.toMatchObject({ code: '23514' });
  });

  it('an approval names the approver and the reference, leaves the text alone, and takes the server time', async () => {
    await expect(sql`update wakalah_wordings set label = 'v1.0', in_use_from = now() where in_use_from is null`.execute(as(REVIEWER))).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update wakalah_wordings set label = 'v1.0', in_use_from = now() where in_use_from is null`)).rejects.toMatchObject({ code: '23514' });
    await expect(approve(REVIEWER, 'v1.0', WORKER)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update wakalah_wordings set text_en = ${text('z')}::jsonb, label = 'v1.0', in_use_from = now(), approved_by = ${REVIEWER}::uuid, approved_at = now(), reference = 'F' where in_use_from is null`.execute(as(REVIEWER)))
      .rejects.toMatchObject({ code: '42501' });
    await approve(REVIEWER, 'v1.0');
    const [r] = await admin<Row>(db.url, `select approved_by, in_use_from = approved_at as same, in_use_from > now() - interval '1 minute' as recent from wakalah_wordings where label = 'v1.0'`);
    expect(r).toEqual({ approved_by: REVIEWER, same: true, recent: true }); // the 2020 date sent above is ignored
  });

  it('a version that is or was in use never changes and nothing is deleted, not even by the superuser', async () => {
    for (const label of ['v0.1', 'v1.0']) {
      await expect(admin(db.url, `update wakalah_wordings set reference = 'other' where label = $1`, [label])).rejects.toMatchObject({ code: '42501' });
      await expect(admin(db.url, `delete from wakalah_wordings where label = $1`, [label])).rejects.toMatchObject({ code: '42501' });
    }
    await expect(sql`update wakalah_wordings set text_en = ${text('z')}::jsonb where label = 'v1.0'`.execute(as(REVIEWER))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`delete from wakalah_wordings`.execute(as(REVIEWER))).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `truncate wakalah_wordings`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `insert into wakalah_wordings (label, in_use_from, text_en, text_ar) values ('v0.2', now(), $1, $1)`, [text('x')])).rejects.toMatchObject({ code: '42501' });
  });

  it('writes the audit log', async () => {
    const rows = await admin<Row>(db.url, `select action, user_id from audit_log where table_name = 'wakalah_wordings' and user_id is not null order by id`);
    expect(rows).toEqual([{ action: 'INSERT', user_id: REVIEWER }, { action: 'UPDATE', user_id: REVIEWER }]);
  });
});

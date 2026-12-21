import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runRetagNightly } from './retag-nightly';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('nightly retag job', () => {
  let tdb: TestDb;
  let gz: string;
  const admin = async <T extends pg.QueryResultRow = Row>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query<T>(text, params)).rows; } finally { await c.end(); }
  };
  const run = (asOf: Date) => runRetagNightly(tdb.asRole('app_worker'), () => undefined, asOf);
  const person = async (o: { dob: string; role?: string; gender?: string }) => {
    const hh = (await admin(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id as string;
    const id = (await admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'P',$4,$5) returning id`,
      [gz, hh, o.role ?? 'head', o.dob, o.gender ?? 'male']))[0]!.id as string;
    return { hh, id };
  };
  const tagsOf = async (id: string) => (await admin(`select t.key from person_tags pt join tags t on t.id = pt.tag_id where pt.person_id = $1 order by t.key`, [id])).map((r) => r.key);
  const relate = async (id: string, relation: string, status: string) => {
    const hh = (await admin(`select household_id from persons where id = $1`, [id]))[0]!.household_id;
    const rel = (await admin(`insert into persons (country_id, household_id, role_in_household, name_en, deceased) values ($1,$2,'other_adult','R',true) returning id`, [gz, hh]))[0]!.id;
    await admin(`insert into person_relations (country_id, person_id, related_person_id, relation, status) values ($1,$2,$3,$4,$5)`, [gz, id, rel, relation, status]);
  };

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0]!.id;
  });
  afterAll(async () => { await tdb.stop(); });

  it('nightly at +7 months → Medical Case, history records the change', async () => {
    const p = await person({ dob: '1980-01-01' });
    await admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated, evacuated_on) values ($1,$2,'{"Burns"}','urgent',true,'2026-09-21')`, [gz, p.id]);
    await run(new Date('2026-12-21T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual(['new_medical_evacuee']);
    await run(new Date('2027-07-21T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual(['medical_case']);
    const hist = await admin(`select t.key, h.added_on::text, h.removed_on::text from person_tag_history h join tags t on t.id = h.tag_id where h.person_id = $1 order by h.added_on`, [p.id]);
    expect(hist).toEqual([
      { key: 'new_medical_evacuee', added_on: '2026-12-21', removed_on: '2027-07-21' },
      { key: 'medical_case', added_on: '2027-07-21', removed_on: null },
    ]);
  });

  it('evacuee without date gets no evacuee tag', async () => {
    const p = await person({ dob: '1980-01-01' });
    await admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated) values ($1,$2,'{"Burns"}','urgent',true)`, [gz, p.id]);
    await run(new Date('2026-12-21T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual([]);
  });

  it('orphan with deceased mother still tagged', async () => {
    const p = await person({ dob: '2015-01-01', role: 'child' });
    await relate(p.id, 'father', 'deceased');
    await relate(p.id, 'mother', 'deceased');
    await run(new Date('2026-12-21T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual(['orphan']);
  });

  it('turning 18 removes Orphan nightly', async () => {
    const p = await person({ dob: '2009-01-10', role: 'child' });
    await relate(p.id, 'father', 'deceased');
    await run(new Date('2027-01-09T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual(['orphan']);
    await run(new Date('2027-01-10T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual([]);
  });

  it('retag does not touch enrollments', async () => {
    const p = await person({ dob: '1980-01-01', gender: 'female' });
    await admin(`update persons set marital_status = 'widowed' where id = $1`, [p.id]);
    const prog = (await admin(`insert into programs (code, name_en, name_ar) values ('retag_p','P','ب') returning id`))[0]!.id;
    await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, p.hh, prog]);
    const before = await admin(`select * from enrollments order by id`);
    await run(new Date('2026-12-21T02:00:00Z'));
    expect(await tagsOf(p.id)).toEqual(['widow']);
    expect(await admin(`select * from enrollments order by id`)).toEqual(before);
  });

  it('a deceased person and a deactivated tag are closed nightly, with history', async () => {
    const w = await person({ dob: '1980-01-01', gender: 'female' });
    await admin(`update persons set marital_status = 'widowed' where id = $1`, [w.id]);
    const o = await person({ dob: '2015-01-01', role: 'child' });
    await relate(o.id, 'father', 'deceased');
    await run(new Date('2026-12-21T02:00:00Z'));
    expect([await tagsOf(w.id), await tagsOf(o.id)]).toEqual([['widow'], ['orphan']]);
    await admin(`update persons set deceased = true where id = $1`, [w.id]);
    await admin(`update tags set active = false where key = 'orphan'`);
    try {
      await run(new Date('2026-12-22T02:00:00Z'));
      expect([await tagsOf(w.id), await tagsOf(o.id)]).toEqual([[], []]);
      const closed = await admin(`select removed_on::text r from person_tag_history where person_id = any ($1) order by person_id`, [[w.id, o.id]]);
      expect(closed.map((x) => x.r)).toEqual(['2026-12-22', '2026-12-22']);
    } finally {
      await admin(`update tags set active = true where key = 'orphan'`);
    }
  });
});

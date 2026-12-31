import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runProgramSuggestionsNightly } from './program-suggestions-nightly';

describe('program suggestions nightly', () => {
  let tdb: TestDb;
  let gz: string;
  let eg: string;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const run = () => runProgramSuggestionsNightly(tdb.asRole('app_worker'), () => undefined);
  let seq = 0;
  const program = async (rules: object[] | null, country = gz) => {
    const [p] = await admin(`insert into programs (code, name_ar, name_en) values ($1,$1,$1) returning id`, [`p${(seq += 1)}`]);
    await admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p.id, country]);
    if (rules) await admin(`insert into program_rules (program_id, rules) values ($1,$2::jsonb)`, [p.id, JSON.stringify(rules)]);
    return p.id as string;
  };
  const family = async (members = 1, status = 'active') => {
    const [x] = await admin(`insert into households (country_id, status, intake_source, preferred_language, address) values ($1,$2,'staff','ar','{"governorate":"Gaza"}') returning id`, [gz, status]);
    for (let i = 0; i < members; i += 1) await member(x.id, i === 0 ? 'head' : 'child');
    return x.id as string;
  };
  const member = async (hh: string, role = 'child') => (await admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,$3,'P') returning id`, [gz, hh, role]))[0].id as string;
  const open = async (hh: string) => (await admin(`select program_id from review_items where household_id = $1 and kind = 'program_suggestion' and status = 'open'`, [hh])).map((r) => r.program_id as string);
  const more = (n: number) => ({ field: 'memberCount', op: 'more_than', value: n });
  /** What the API does when an approver denies: the item is done and the family's facts at that moment are kept (here: those of the last run). */
  const deny = async (hh: string) => {
    await admin(`update review_items set status = 'done', decided_at = now(), decision = '{"decision":"deny"}' where household_id = $1 and kind = 'program_suggestion'`, [hh]);
    await admin(`update program_suggestions set status = 'denied' where household_id = $1`, [hh]);
  };

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
    eg = (await admin(`select id from countries where code = 'EG'`))[0].id;
  });
  beforeEach(async () => {
    // the earlier tests' families and programs step aside
    await admin(`update households set status = 'inactive'`);
    await admin(`update programs set active = false`);
  });
  afterAll(() => tdb?.stop());

  it('what a family matches on the first run is recorded silently; a later match opens one item, once', async () => {
    await program([{ field: 'governorate', op: 'is', value: 'Gaza' }]);
    const big = await program([more(2)]);
    const f = await family(2);
    expect(await run()).toEqual({ families: 1, opened: 0, closed: 0 });
    await member(f);
    expect(await run()).toMatchObject({ opened: 1 });
    expect(await open(f)).toEqual([big]);
    expect(await run()).toMatchObject({ opened: 0, closed: 0 });
  });

  it('a program added later, or a changed rule, suggests to the families already known', async () => {
    const f = await family(3);
    await run();
    const p = await program([more(2)]);
    expect(await run()).toMatchObject({ opened: 1 });
    expect(await open(f)).toEqual([p]);
  });

  it('only approved families, only programs of their country, and never a program without rules', async () => {
    const pending = await family(1, 'pending_review');
    const f = await family(1);
    await run();
    await program([more(0)], eg);
    await program(null);
    await admin(`insert into program_rules (program_id, rules) select id, '[]' from programs p where not exists (select 1 from program_rules r where r.program_id = p.id)`);
    const p = await program([more(0)]);
    expect(await run()).toMatchObject({ families: 1, opened: 1 });
    expect(await open(f)).toEqual([p]);
    expect(await open(pending)).toEqual([]);
  });

  it('a family in the program, waiting for it or decided "not now" is not suggested', async () => {
    const [a, b, c, d] = [await family(1), await family(1), await family(1), await family(1)];
    await run();
    const p = await program([more(0)]);
    await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$4,'active'), ($1,$3,$4,'waiting_list')`, [gz, a, b, p]);
    await admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, reason) values ($1,$2,$3,'not_now','no_funding')`, [c, p, gz]);
    await run();
    expect(await Promise.all([a, b, c, d].map(open))).toEqual([[], [], [], [p]]);
    // leaving the program does not bring a suggestion the next night: the match is not new
    await admin(`update enrollments set status = 'ended' where household_id = $1`, [a]);
    expect(await run()).toMatchObject({ opened: 0 });
  });

  it('a denied suggestion comes back only after the facts of the family change', async () => {
    const f = await family(3);
    await run();
    const p = await program([more(2)]);
    await run();
    await deny(f);
    expect(await run()).toMatchObject({ opened: 0 });
    // another rule with the same answers is still the same family
    await admin(`update program_rules set rules = $2::jsonb where program_id = $1`, [p, JSON.stringify([more(5)])]);
    await run();
    await admin(`update program_rules set rules = $2::jsonb where program_id = $1`, [p, JSON.stringify([more(2)])]);
    expect(await run()).toMatchObject({ opened: 0 });
    await member(f);
    expect(await run()).toMatchObject({ opened: 1 });
    expect(await open(f)).toEqual([p]);
  });

  it('an open item closes when the match is gone or no longer needed, and a switched-off program is left alone', async () => {
    const f = await family(3);
    await run();
    const [gone, joined, off] = [await program([more(2)]), await program([more(0)]), await program([more(0)])];
    await run();
    expect((await open(f)).sort()).toEqual([gone, joined, off].sort());
    await admin(`update persons set deceased = true where household_id = $1 and role_in_household = 'child'`, [f]);
    await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, f, joined]);
    await admin(`update programs set active = false where id = $1`, [off]);
    expect(await run()).toMatchObject({ opened: 0, closed: 2 });
    expect(await open(f)).toEqual([off]);
    await admin(`update programs set active = true where id = $1`, [off]);
    expect(await run()).toMatchObject({ opened: 0, closed: 0 });
  });

  it('a rule that reads medical answers opens a suggestion that only staff with medical access see', async () => {
    const [urgent, routine, none] = [await family(1), await family(1), await family(1)];
    await run();
    const med = await program([{ field: 'anyCondition', op: 'is', value: true }, { field: 'highestUrgency', op: 'is_one_of', value: ['urgent', 'critical'] }]);
    const head = async (f: string) => (await admin(`select id from persons where household_id = $1`, [f]))[0].id as string;
    await admin(`insert into medical_needs (country_id, person_id, conditions, urgency) values ($1,$2,'{Asthma}','urgent'), ($1,$3,'{Asthma}','routine')`, [gz, await head(urgent), await head(routine)]);
    expect(await run()).toMatchObject({ opened: 1 });
    expect(await Promise.all([urgent, routine, none].map(open))).toEqual([[med], [], []]);
    const seen = (medical: string) => tdb.asRole('app_api', [gz]).transaction().execute(async (tx) => {
      await sql`select set_config('app.medical_country_ids', ${medical}, true)`.execute(tx);
      const n = async (t: string) => (await sql`select 1 from ${sql.table(t)} where household_id = ${urgent}::uuid`.execute(tx)).rows.length;
      return [await n('review_items'), await n('program_suggestions')];
    });
    expect(await seen('')).toEqual([0, 0]);
    expect(await seen(gz)).toEqual([1, 1]);
  });

  it('suggests rent support to a family that rents, or is displaced and said it would rent', async () => {
    const homes = [{ type: 'renting' }, { type: 'displaced', answers: { wouldRent: 'yes' } }, { type: 'displaced', answers: { wouldRent: 'no' } }, { type: 'displaced', answers: { wouldRent: 'unsure' } }, { type: 'owned' }];
    const fams: string[] = [];
    for (const x of homes) { const f = await family(1); await admin(`update households set housing = $2 where id = $1`, [f, JSON.stringify(x)]); fams.push(f); }
    await run();
    const p = await program([{ field: 'needsRent', op: 'is', value: true }]);
    await run();
    expect(await Promise.all(fams.map(open))).toEqual([[p], [p], [], [], []]);
    // the answer comes later
    await admin(`update households set housing = '{"type":"displaced","answers":{"wouldRent":"yes"}}' where id = $1`, [fams[3]]);
    await run();
    expect(await open(fams[3]!)).toEqual([p]);
  });

  it('the worker reads no table', async () => {
    const w = tdb.asRole('app_worker');
    for (const t of ['program_suggestions', 'program_suggestion_baselines', 'program_rules']) await expect(sql`select * from ${sql.table(t)}`.execute(w)).rejects.toThrow(/permission denied/i);
  });
});

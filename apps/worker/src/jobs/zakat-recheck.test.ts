import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { ZAKAT_OUTCOMES } from '@bms/shared';
import { renderStaffEmail } from '../render';
import { markExpiredForReview, recheck, type RecheckDeps } from './zakat-recheck';

const wealth = (cash: string) => ({ currency: 'USD', monthlyIncome: '0', cash, gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' });
const answers = (cash: string, over: Record<string, unknown> = {}) => ({ muslim: 'yes', sayyid: 'no', wealth: wealth(cash), ...over });
const SETTINGS = `null, 87.48, 612.36, 'gold', 'global', false, 12, 'follow_guardian', 'r', 'ref'`;

describe('zakat recheck job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let eg: string;
  let wb: string;
  const CW = 'cccccccc-0000-0000-0000-000000000001';
  const OTHER_CW = 'cccccccc-0000-0000-0000-000000000002';
  let queued: string[] = [];
  const deps = (): RecheckDeps => ({ db, baseUrl: 'https://app.example.org', enqueueEmail: async (id) => void queued.push(id) });

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const rate = (currency: string, usd: string, daysAgo: number, country: string | null = null) =>
    admin(
      `insert into rates (rate_date, currency, country_id, usd_per_unit, source, status) values (((now() at time zone 'utc')::date - $1::int), $2, $3, $4, 'feed', 'confirmed')`,
      [daysAgo, currency, country, usd],
    );
  /** A person who already has a stored needs_review / no_settings result, as a fresh intake without settings would. */
  async function seedPerson(o: { country: string; answers: unknown; role?: string; dob?: string; caseWorker?: string | null; household?: string; name?: string }) {
    let household = o.household;
    if (!household) {
      household = (
        await admin<{ id: string }>(
          `insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id) values ($1,'active','two_parents','staff','ar',$2) returning id`,
          [o.country, o.caseWorker === undefined ? CW : o.caseWorker],
        )
      )[0]!.id;
    }
    const p = (
      await admin<{ id: string }>(
        `insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,$3,$4,$5) returning id`,
        [o.country, household, o.role ?? 'head', o.name ?? 'Seeded Person', o.dob ?? '1980-01-01'],
      )
    )[0]!.id;
    const a = (
      await admin<{ id: string }>(
        `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'needs_review','{no_settings}','intake') returning id`,
        [o.country, p, JSON.stringify(o.answers)],
      )
    )[0]!.id;
    await admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, reason, assessment_id) values ($1,$2,'needs_review','no_settings',$3)`, [o.country, p, a]);
    return { personId: p, householdId: household };
  }
  const current = async (personId: string) =>
    (await admin<{ status: string; reason: string }>(`select status, reason from zakat_eligibility_determinations where person_id = $1 order by valid_from desc, created_at desc limit 1`, [personId]))[0]!;
  const nDeterminations = async (country: string) => Number((await admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations where country_id = $1`, [country]))[0]!.n);
  const audits = async (country: string) =>
    admin<{ context: { countryId: string | null; checked: number; changed: number } }>(`select context from audit_log where action = 'zakat_recheck' and context ->> 'countryId' = $1 order by id`, [country]);

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    const c = await admin<{ id: string; code: string }>(`select id, code from countries where code in ('GZ','EG','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    await admin(`insert into users (id, email, name_en, locale) values ($1, 'cw@example.org', 'Cara Worker', 'en'), ($2, 'cw2@example.org', 'Dan Other', 'en')`, [CW, OTHER_CW]);
    await admin(`insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
                 values (${SETTINGS})`);
    await rate('XAU', '60', 3);
    await rate('XAG', '0.8', 3);
    db = tdb.asRole('app_worker');
  });
  afterAll(() => tdb.stop());

  it('writes one new determination when a raised gold price moves one of three people across the nisab, and is idempotent', async () => {
    const a = await seedPerson({ country: gz, answers: answers('8000'), name: 'Alice Alpha' });
    const b = await seedPerson({ country: gz, answers: answers('1000'), name: 'Bob Beta' });
    const c = await seedPerson({ country: gz, answers: answers('20000'), name: 'Carol Gamma' });
    // Baseline: the first run moves everybody off the stored no_settings result.
    expect(await recheck(deps(), { countryId: gz, reason: 'settings' })).toEqual({ checked: 3, changed: 3 });
    expect((await current(a.personId)).status).toBe('not_eligible_nisab'); // 8000 > 87.48 g x $60
    expect((await current(b.personId)).status).toBe('eligible');
    expect((await current(c.personId)).status).toBe('not_eligible_nisab');
    queued = [];

    await rate('XAU', '100', 0); // nisab becomes $8,748: Alice is now below it
    const before = await nDeterminations(gz);
    expect(await recheck(deps(), { countryId: gz, reason: 'rates' })).toEqual({ checked: 3, changed: 1 });
    expect(await nDeterminations(gz)).toBe(before + 1);
    expect(await current(a.personId)).toMatchObject({ status: 'eligible', reason: 'below_nisab' });
    const kinds = await admin<{ change_reason_kind: string; change_detail: string }>(`select change_reason_kind, change_detail from zakat_assessments where person_id = $1 order by created_at desc limit 1`, [a.personId]);
    expect(kinds[0]).toEqual({ change_reason_kind: 'recheck', change_detail: 'rates' });
    // the previous determination was closed, so exactly one is open per person
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations where person_id = $1 and valid_to is null`, [a.personId]))[0]!.n)).toBeLessThanOrEqual(1);

    const audit = await audits(gz);
    expect(audit.at(-1)!.context).toEqual({ countryId: gz, checked: 3, changed: 1 });

    // again: nothing new, still audited
    const n = await nDeterminations(gz);
    const assessmentsBefore = Number((await admin<{ n: string }>(`select count(*) n from zakat_assessments where country_id = $1`, [gz]))[0]!.n);
    expect(await recheck(deps(), { countryId: gz, reason: 'rates' })).toEqual({ checked: 3, changed: 0 });
    expect(await nDeterminations(gz)).toBe(n);
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_assessments where country_id = $1`, [gz]))[0]!.n)).toBe(assessmentsBefore);
    expect((await audits(gz)).at(-1)!.context).toEqual({ countryId: gz, checked: 3, changed: 0 });
    expect((await audits(gz)).length).toBe(audit.length + 1);
  });

  it('notifies the case worker once per changed household, with one name-free email', async () => {
    await seedPerson({ country: eg, answers: answers('8000'), caseWorker: CW, name: 'Zainab Zahra' }); // not eligible -> will become eligible
    const h2 = await seedPerson({ country: eg, answers: answers('8000'), caseWorker: CW, name: 'Yusuf Yamani' });
    await seedPerson({ country: eg, answers: answers('8000'), caseWorker: CW, household: h2.householdId, role: 'spouse', name: 'Layla Yamani' });
    await seedPerson({ country: eg, answers: answers('8000'), caseWorker: OTHER_CW, name: 'Omar Other' });
    queued = [];
    // all four have no_settings stored; the first run changes all of them (settings are global and present)
    const r = await recheck(deps(), { countryId: eg, reason: 'settings' });
    expect(r).toEqual({ checked: 4, changed: 4 });

    const notes = await admin<{ user_id: string; kind: string; payload: Record<string, string> }>(`select user_id, kind, payload from staff_notifications where country_id = $1 order by created_at`, [eg]);
    expect(notes.filter((n) => n.user_id === CW)).toHaveLength(3 - 1); // 3 persons in 2 households of CW -> 2 notices
    expect(notes.filter((n) => n.user_id === OTHER_CW)).toHaveLength(1);
    for (const n of notes) {
      expect(n.kind).toBe('zakat_changes');
      expect(Object.keys(n.payload).sort()).toEqual(['householdId', 'runId']);
    }
    // one email per case worker per run
    expect(queued).toHaveLength(2);
    const mails = await admin<{ recipient_user_id: string; template: string; vars: Record<string, string>; status: string }>(
      `select recipient_user_id, template, vars, status from outbox_messages where id = any($1::uuid[]) order by recipient_user_id`,
      [queued],
    );
    expect(mails.map((m) => m.recipient_user_id)).toEqual([CW, OTHER_CW]);
    for (const m of mails) {
      expect(m.template).toBe('zakat_changes');
      expect(Object.keys(m.vars)).toEqual(['link']);
      expect(m.vars.link).toBe('https://app.example.org/beneficiaries');
    }
    for (const locale of ['en', 'ar'] as const) {
      const { html, text } = await renderStaffEmail('zakat_changes', locale, { recipientName: 'Cara Worker', ...mails[0]!.vars });
      const body = `${html}\n${text}`.toLowerCase();
      for (const name of ['zainab', 'yusuf', 'layla', 'omar', 'zahra', 'yamani']) expect(body).not.toContain(name);
      for (const o of ZAKAT_OUTCOMES) expect(body).not.toContain(o);
    }
    expect((await renderStaffEmail('zakat_changes', 'en', { recipientName: 'x', link: 'https://l' })).text).toContain('There are zakat status changes to review.');
  });

  it('an unsure answer stays needs_review and never becomes eligible, even with tiny wealth', async () => {
    const p = await seedPerson({ country: wb, answers: answers('10', { muslim: 'unsure' }), name: 'Unsure Person' });
    await recheck(deps(), { countryId: wb, reason: 'settings' });
    expect(await current(p.personId)).toEqual({ status: 'needs_review', reason: 'unsure_answer' });
    await recheck(deps(), { countryId: wb, reason: 'rates' });
    expect((await current(p.personId)).status).toBe('needs_review');
    const all = await admin<{ outcome: string }>(`select outcome from zakat_assessments where person_id = $1`, [p.personId]);
    expect(all.map((x) => x.outcome)).not.toContain('eligible');
  });

  it('a child follows the guardian\'s new outcome (adults first), and a non-muslim guardian gives guardian_wealth_unknown', async () => {
    const g = await seedPerson({ country: gz, answers: answers('1000'), name: 'Guardian' });
    const kid = await seedPerson({ country: gz, answers: answers('0'), household: g.householdId, role: 'child', dob: '2018-01-01', name: 'Kid' });
    await admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [gz, kid.personId, g.personId]);
    await recheck(deps(), { countryId: gz, reason: 'settings' });
    expect(await current(g.personId)).toMatchObject({ status: 'eligible' });
    expect(await current(kid.personId)).toEqual({ status: 'eligible', reason: 'follows_guardian' });
    // the guardian's stored answers become non-Muslim (a correction through the API); the recheck moves the child with them
    const a2 = (await admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'eligible','{below_nisab}','correction') returning id`, [gz, g.personId, JSON.stringify(answers('1000', { muslim: 'no' }))]))[0]!.id;
    await admin(`update zakat_eligibility_determinations set valid_to = now() where person_id = $1 and valid_to is null`, [g.personId]);
    await admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, reason, assessment_id) values ($1,$2,'eligible','below_nisab',$3)`, [gz, g.personId, a2]);
    await recheck(deps(), { countryId: gz, reason: 'settings' });
    expect(await current(g.personId)).toMatchObject({ status: 'not_eligible_non_muslim' });
    expect(await current(kid.personId)).toEqual({ status: 'needs_review', reason: 'guardian_wealth_unknown' });
  });

  it('a country with its own settings version and local rates is rechecked with those, not the global ones', async () => {
    const eg2 = await seedPerson({ country: eg, answers: answers('5000'), caseWorker: null, name: 'Local Rules' });
    await recheck(deps(), { countryId: eg, reason: 'settings' });
    // global: gold $100/g x 87.48 g = $8,748 nisab, 5000 is below it
    expect((await current(eg2.personId)).status).toBe('eligible');
    // EG's own version: local prices, a 10 g nisab
    await admin(`insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
                 values ($1, 10, 70, 'gold', 'local', false, 12, 'follow_guardian', 'r', 'ref')`, [eg]);
    // no local gold rate yet: strictly local, no fallback to the global one
    await recheck(deps(), { countryId: eg, reason: 'settings' });
    expect(await current(eg2.personId)).toEqual({ status: 'needs_review', reason: 'no_rate' });
    await rate('XAU', '100', 0, eg); // local nisab = 10 g x $100 = $1,000
    await recheck(deps(), { countryId: eg, reason: 'rates' });
    expect(await current(eg2.personId)).toMatchObject({ status: 'not_eligible_nisab' });
    const last = (await admin<{ settings_version_id: string; country_id: string }>(
      `select a.settings_version_id, v.country_id from zakat_assessments a join zakat_settings_versions v on v.id = a.settings_version_id where a.person_id = $1 order by a.created_at desc limit 1`,
      [eg2.personId],
    ))[0]!;
    expect(last.country_id).toBe(eg);
  });

  it('an expired guardian is read as needs_review / expired: a child with no wealth is not written as eligible', async () => {
    const g = await seedPerson({ country: wb, answers: answers('100'), name: 'Expired Guardian' }); // stale answers would compute as eligible
    await admin(`update zakat_eligibility_determinations set valid_to = valid_from where person_id = $1`, [g.personId]);
    const kid = await seedPerson({ country: wb, answers: answers('0', { wealth: null }), household: g.householdId, role: 'child', dob: '2018-01-01', name: 'Kid Of Expired' });
    await admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [wb, kid.personId, g.personId]);
    await recheck(deps(), { countryId: wb, reason: 'settings' });
    const k = await current(kid.personId);
    expect(k.status).toBe('needs_review');
    expect(k.reason).toBe('follows_guardian,expired');
    // the guardian herself is left to the review queue: not rechecked, still reads expired
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations where person_id = $1`, [g.personId]))[0]!.n)).toBe(1);
    expect((await admin<{ outcome: string; expired: boolean }>(`select outcome, expired from app.zakat_standing($1)`, [g.personId]))[0]).toEqual({ outcome: 'needs_review', expired: true });
  });

  it('an expired person who crosses the nisab is not rechecked and still reads needs_review / expired', async () => {
    const e = await seedPerson({ country: wb, answers: answers('8000'), name: 'Expired Crosser' });
    await admin(`update zakat_eligibility_determinations set valid_to = valid_from where person_id = $1`, [e.personId]);
    await recheck(deps(), { countryId: wb, reason: 'rates' });
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations where person_id = $1`, [e.personId]))[0]!.n)).toBe(1);
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_assessments where person_id = $1`, [e.personId]))[0]!.n)).toBe(1);
    expect((await admin<{ outcome: string; reasons: string[]; expired: boolean }>(`select outcome, reasons, expired from app.zakat_standing($1)`, [e.personId]))[0]).toEqual({ outcome: 'needs_review', reasons: ['expired'], expired: true });
  });

  it('a changed outcome keeps the previous valid_to: a recheck never extends validity', async () => {
    const v = await seedPerson({ country: wb, answers: answers('1000'), name: 'Valid Until' });
    await admin(`update zakat_eligibility_determinations set valid_to = now() + interval '30 days' where person_id = $1`, [v.personId]);
    const old = (await admin<{ valid_to: Date }>(`select valid_to from zakat_eligibility_determinations where person_id = $1`, [v.personId]))[0]!.valid_to;
    await recheck(deps(), { countryId: wb, reason: 'settings' });
    const rows = await admin<{ status: string; valid_to: Date | null }>(`select status, valid_to from zakat_eligibility_determinations where person_id = $1 order by valid_from desc, created_at desc`, [v.personId]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.status).toBe('eligible');
    expect(rows[0]!.valid_to!.getTime()).toBe(old.getTime());
  });

  it('write_recheck skips (false, nothing written) a determination that expired since it was read', async () => {
    const v = await seedPerson({ country: wb, answers: answers('1000'), name: 'Expires Midway' });
    const det = (await admin<{ id: string }>(`select id from zakat_eligibility_determinations where person_id = $1`, [v.personId]))[0]!.id;
    await admin(`update zakat_eligibility_determinations set valid_to = valid_from where id = $1`, [det]);
    const r = await sql<{ w: boolean }>`select app.write_recheck(${v.personId}::uuid, ${det}::uuid, null, '{}'::uuid[], null, null, 'eligible', '{below_nisab}'::text[], false, 'rates', ${'dddddddd-0000-0000-0000-0000000000aa'}::uuid, null) as w`.execute(db);
    expect(r.rows[0]!.w).toBe(false);
    expect(Number((await admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations where person_id = $1`, [v.personId]))[0]!.n)).toBe(1);
  });

  it('with no settings version at all nobody is eligible', async () => {
    const fresh = await startTestDb();
    try {
      await fresh.migrate();
      const w = fresh.asRole('app_worker');
      const c = new pg.Client({ connectionString: fresh.url });
      await c.connect();
      const g = (await c.query<{ id: string }>(`select id from countries where code = 'GZ'`)).rows[0]!.id;
      const h = (await c.query<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [g])).rows[0]!.id;
      const p = (await c.query<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','N') returning id`, [g, h])).rows[0]!.id;
      const a = (await c.query<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'eligible','{below_nisab}','intake') returning id`, [g, p, JSON.stringify(answers('1'))])).rows[0]!.id;
      await c.query(`insert into zakat_eligibility_determinations (country_id, person_id, status, reason, assessment_id) values ($1,$2,'eligible','below_nisab',$3)`, [g, p, a]);
      expect(await recheck({ db: w, baseUrl: 'https://x', enqueueEmail: async () => undefined }, { countryId: null, reason: 'daily' })).toEqual({ checked: 1, changed: 1 });
      const d = (await c.query<{ status: string; reason: string }>(`select status, reason from zakat_eligibility_determinations where person_id = $1 order by valid_from desc limit 1`, [p])).rows[0]!;
      expect(d).toEqual({ status: 'needs_review', reason: 'no_settings' });
      await c.end();
    } finally {
      await fresh.stop();
    }
  });

  it('the app_worker role can reach the recheck only through the definer functions', async () => {
    await expect(sql`select * from zakat_assessments`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`select * from staff_notifications`.execute(db)).rejects.toThrow(/permission denied/i);
  });

  it('markExpiredForReview opens one zakat_review item per person with an expired determination, once each across runs', async () => {
    const mk = async (expiredDays: number | null, o: { deceased?: boolean } = {}) => {
      const hid = (await admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
      const pid = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, deceased) values ($1,$2,'head','Exp',$3) returning id`, [gz, hid, o.deceased ?? false]))[0]!.id;
      const aid = (await admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'eligible','{below_nisab}','intake') returning id`, [gz, pid, JSON.stringify(answers('1'))]))[0]!.id;
      await admin(
        `insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id)
         values ($1,$2,'eligible','below_nisab', now() - interval '400 days', case when $4::int is null then null else now() - ($4::int || ' days')::interval end, $3)`,
        [gz, pid, aid, expiredDays],
      );
      return { hid, pid };
    };
    const expired = await mk(5);
    const current = await mk(-30); // valid for another 30 days
    const adHoc = await mk(null);
    const dead = await mk(5, { deceased: true });
    const count = (pid: string) => admin<{ kind: string; status: string; household_id: string }>(`select kind, status, household_id from review_items where person_id = $1`, [pid]);

    expect(await markExpiredForReview({ db })).toBeGreaterThanOrEqual(1);
    expect(await count(expired.pid)).toEqual([{ kind: 'zakat_review', status: 'open', household_id: expired.hid }]);
    for (const x of [current, adHoc, dead]) expect(await count(x.pid)).toEqual([]);
    // idempotent: a second run, and a third, add nothing for anyone
    expect(await markExpiredForReview({ db })).toBe(0);
    expect(await markExpiredForReview({ db })).toBe(0);
    expect(await count(expired.pid)).toHaveLength(1);
    // once the item is done and the person is still expired, they are marked again
    await admin(`update review_items set status = 'done', decided_at = now() where person_id = $1`, [expired.pid]);
    expect(await markExpiredForReview({ db })).toBe(1);
    expect(await count(expired.pid)).toHaveLength(2);
  });

  it('a determination a Sharia reviewer wrote stands through the daily recheck, and its children follow it', async () => {
    const hid = (await admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, family_type) values ($1,'active','staff','ar','two_parents') returning id`, [gz]))[0]!.id;
    const pid = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'head','Reviewed','1980-01-01') returning id`, [gz, hid]))[0]!.id;
    const unsure = { muslim: 'unsure', sayyid: 'no', wealth: wealth('1') };
    const aid = (await admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind, change_detail) values ($1,$2,$3::jsonb,'eligible','{sharia_review}','change','ok') returning id`, [gz, pid, JSON.stringify(unsure)]))[0]!.id;
    await admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_to, assessment_id) values ($1,$2,'eligible','sharia_review', now() + interval '300 days', $3)`, [gz, pid, aid]);
    await recheck(deps(), { countryId: gz, reason: 'daily' });
    const d = await admin<{ status: string; reason: string }>(`select status, reason from zakat_eligibility_determinations where person_id = $1 order by valid_from desc`, [pid]);
    expect(d).toEqual([{ status: 'eligible', reason: 'sharia_review' }]); // the unsure answer is not recomputed over the reviewer's decision
  });

  it('a reviewer-eligible person whose settings are gone is rechecked normally: needs_review no_settings, never eligible (Review Focus 2)', async () => {
    const fresh = await startTestDb();
    try {
      await fresh.migrate();
      const w = fresh.asRole('app_worker');
      const c = new pg.Client({ connectionString: fresh.url });
      await c.connect();
      const g = (await c.query<{ id: string }>(`select id from countries where code = 'GZ'`)).rows[0]!.id;
      const h = (await c.query<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [g])).rows[0]!.id;
      const p = (await c.query<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'head','R','1980-01-01') returning id`, [g, h])).rows[0]!.id;
      const a = (await c.query<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'eligible','{sharia_review}','change') returning id`, [g, p, JSON.stringify(answers('1', { muslim: 'unsure' }))])).rows[0]!.id;
      await c.query(`insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_to, assessment_id) values ($1,$2,'eligible','sharia_review', now() + interval '300 days', $3)`, [g, p, a]);
      await recheck({ db: w, baseUrl: 'https://x', enqueueEmail: async () => undefined }, { countryId: null, reason: 'daily' });
      const d = (await c.query<{ status: string; reason: string }>(`select status, reason from zakat_eligibility_determinations where person_id = $1 order by valid_from desc limit 1`, [p])).rows[0]!;
      expect(d).toEqual({ status: 'needs_review', reason: 'no_settings' });
      await c.end();
    } finally {
      await fresh.stop();
    }
  });

  it('a recheck keeps the open zakat_review item in step: a changed needs_review reason moves its assessment, a definite outcome settles it', async () => {
    const settled = await seedPerson({ country: eg, answers: answers('1000'), name: 'Settles' });
    const moved = await seedPerson({ country: eg, answers: answers('1000', { muslim: 'unsure' }), name: 'Moves' });
    const item = async (personId: string) => (await admin<{ id: string; status: string; assessment_id: string; decision: unknown }>(`select id, status, assessment_id, decision from review_items where person_id = $1`, [personId]))[0]!;
    for (const x of [settled, moved]) {
      await admin(`insert into review_items (country_id, kind, household_id, person_id, assessment_id) select $1, 'zakat_review', $2, $3, id from zakat_assessments where person_id = $3`, [eg, x.householdId, x.personId]);
    }
    const movedBefore = await item(moved.personId);
    await recheck(deps(), { countryId: eg, reason: 'settings' });
    const latest = async (personId: string) => (await admin<{ id: string }>(`select id from zakat_assessments where person_id = $1 order by created_at desc, id desc limit 1`, [personId]))[0]!.id;
    expect((await current(settled.personId)).status).not.toBe('needs_review'); // whichever definite outcome the rates in force give
    expect(await item(settled.personId)).toMatchObject({ status: 'done', decision: { auto: 'superseded', assessmentId: await latest(settled.personId) } });
    expect((await current(moved.personId)).status).toBe('needs_review');
    const after = await item(moved.personId);
    expect(after.status).toBe('open');
    expect(after.assessment_id).toBe(await latest(moved.personId));
    expect(after.assessment_id).not.toBe(movedBefore.assessment_id);
  });
});

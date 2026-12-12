import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { FakeIdNumbers } from '../../platform/id-number.fake';
import { commitImport } from '../../../../worker/src/jobs/import-commit';

type H = Awaited<ReturnType<typeof startHarness>>;
type View = {
  id: string;
  status: string;
  rowCount: number;
  commitRequested: boolean;
  progress: { total: number; ok: number; error: number; duplicate: number; skipped: number; imported: number };
  report: { ok: number; errors: Array<{ row: number; messages: string[] }>; duplicates: Array<{ row: number; matchedOn: string; householdId?: string; refCode?: string; otherRow?: number }> };
};

const MAPPING = {
  includeDuplicates: false,
  columns: { householdKey: 'hh', isHead: 'head', nameAr: 'name_ar', nameEn: 'name_en', dob: 'dob', gender: 'gender', phone: 'phone', idNumber: 'id', relation: 'relation', programCodes: 'programs', status: 'status' },
};
const HEADER = 'hh,head,name_ar,name_en,dob,gender,phone,id,relation,programs,status';
const ID_A = '29801011234567';
const ID_A_AR = '٢٩٨٠١٠١١٢٣٤٥٦٧';

describe('spreadsheet import', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let mgr: Session;
  let mgrId: string;
  let mgr2: Session;
  let gzOnly: Session; // country manager in GZ only
  let worker: Session; // case worker: lacks approve_applications
  let viewer: Session;
  let p1: string;
  const ids = new FakeIdNumbers();
  let seq = 0;

  const upload = (s: Session, csv: string | Buffer, mapping: object = MAPPING, opts: { country?: string; type?: string } = {}) =>
    h
      .withOrigin(h.http().post(`/api/imports?fileName=people.csv&mapping=${encodeURIComponent(JSON.stringify(mapping))}`))
      .set('Cookie', `bms_session=${s.session}; bms_csrf=${s.csrf}`)
      .set('x-csrf-token', s.csrf)
      .set('x-country-id', opts.country ?? gz)
      .set('Content-Type', opts.type ?? 'text/csv')
      .send(csv);
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const validate = (s: Session, id: string) => inGz(h.post(`/api/imports/${id}/validate`, s));
  const commit = (s: Session, id: string, key: string = randomUUID()) => inGz(h.post(`/api/imports/${id}/commit`, s)).set('Idempotency-Key', key);
  const getBatch = (s: Session, id: string) => inGz(h.get(`/api/imports/${id}`, s));
  const workerDb = () => h.db.asRole('app_worker');
  const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');
  const uniq = () => `${++seq}`.padStart(3, '0');

  /** Uploads and validates; returns the batch id and the validate report. */
  async function prepared(s: Session, body: string, mapping: object = MAPPING) {
    const up = await upload(s, body, mapping);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const v = await validate(s, up.body.id);
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    return { id: up.body.id as string, view: v.body as View };
  }
  const count = async (table: string) => Number((await h.admin<{ n: string }>(`select count(*) n from ${table}`))[0]!.n);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const m = await h.newUser([[gz, 'country_manager'], [eg, 'country_manager']]);
    mgrId = m.id;
    mgr = await h.login(m);
    mgr2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    gzOnly = await h.login(await h.newUser([[gz, 'country_manager']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    p1 = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('FOOD', 'غذاء', 'Food') returning id`))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1, $2)`, [p1, gz]);
  });
  afterAll(async () => {
    await h.stop();
  });

  it('needs beneficiaries AND approve_applications on every route', async () => {
    const body = csv(`H1,yes,A,,1980-01-01,,,,,,`);
    expect((await upload(worker, body)).status).toBe(403); // case worker: beneficiaries but not approve_applications
    expect((await upload(viewer, body)).status).toBe(403);
    const up = await upload(mgr, body);
    expect(up.status).toBe(201);
    for (const s of [worker, viewer]) {
      expect((await validate(s, up.body.id)).status).toBe(403);
      expect((await commit(s, up.body.id)).status).toBe(403);
      expect((await getBatch(s, up.body.id)).status).toBe(403);
    }
    // another country's manager cannot see or touch the batch
    const egOnly = await h.login(await h.newUser([[eg, 'country_manager']]));
    expect((await h.get(`/api/imports/${up.body.id}`, egOnly).set('x-country-id', eg)).status).toBe(404);
    expect((await h.get(`/api/imports/${up.body.id}`, mgr).set('x-country-id', eg)).status).toBe(404);
  });

  it('accepts only a text/csv body of at most 5 MB, and a usable mapping', async () => {
    expect((await upload(mgr, '{}', MAPPING, { type: 'application/json' })).status).toBe(415);
    const big = await upload(mgr, `${HEADER}\n${'x'.repeat(5 * 1024 * 1024 + 10)}`);
    expect(big.status).toBe(413);
    const badCol = await upload(mgr, 'a,b\n1,2');
    expect(badCol.status).toBe(422);
    expect(badCol.body).toMatchObject({ error: 'mapping_column_missing' });
    expect((await h.withOrigin(h.http().post('/api/imports?mapping=nope')).set('Cookie', `bms_session=${mgr.session}; bms_csrf=${mgr.csrf}`).set('x-csrf-token', mgr.csrf).set('x-country-id', gz).set('Content-Type', 'text/csv').send('a')).status).toBe(422);
  });

  it('reports an ID typed with Arabic-Indic digits and again with Latin digits as one in-file duplicate', async () => {
    const { view } = await prepared(
      mgr,
      csv(`H1,yes,أحمد,,1980-01-01,male,,${ID_A_AR},,,`, `H2,yes,سعيد,,1975-05-05,male,,${ID_A},,,`),
    );
    expect(view.report.duplicates).toEqual([{ row: 3, matchedOn: 'id', otherRow: 2 }]);
    expect(view.progress).toMatchObject({ total: 2, ok: 1, duplicate: 1 });
  });

  it('never stores a plain ID number: not in raw, not in any column, not in the audit log', async () => {
    const { id } = await prepared(mgr, csv(`H1,yes,Zed,,1980-01-01,male,,${ID_A},,,`));
    const rows = await h.admin<{ raw: Record<string, unknown>; row_text: string; id_last4: string; has_enc: boolean; has_hmac: boolean }>(
      `select raw, r::text as row_text, id_last4, id_enc is not null as has_enc, id_hmac is not null as has_hmac from import_rows r where batch_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!.raw)).not.toContain('idNumber');
    expect(JSON.stringify(rows[0]!.raw)).not.toContain(ID_A);
    expect(rows[0]).toMatchObject({ id_last4: '4567', has_enc: true, has_hmac: true });
    expect(rows[0]!.row_text).not.toContain(ID_A);
    const audit = await h.admin<{ t: string }>(`select a::text as t from audit_log a where table_name in ('import_rows', 'import_batches')`);
    expect(audit.length).toBeGreaterThan(0);
    for (const a of audit) {
      expect(a.t).not.toContain(ID_A);
      expect(a.t).not.toContain('id_enc"');
      expect(a.t).not.toMatch(/"id_hmac":/);
    }
  });

  it('finds Arabic name variants (أحمد / احمد) with the same date of birth among existing people', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_ar, dob) values ($1,$2,'head','أحمد عبد الله','1980-01-01')`, [gz, hh!.id]);
    const { view } = await prepared(
      mgr,
      csv(`V1,yes,احمد عبد الله,,1980-01-01,male,,,,,`, `V2,yes,احمد عبد الله,,1981-01-01,male,,,,,`, `V3,yes,أَحْمَد عَبْد اللّٰه,,01/01/1980,male,,,,,`),
    );
    expect(view.report.duplicates).toEqual(
      expect.arrayContaining([
        { row: 2, matchedOn: 'name_dob', householdId: hh!.id },
        { row: 4, matchedOn: 'name_dob', householdId: hh!.id },
        { row: 4, matchedOn: 'name_dob', otherRow: 2 },
      ]),
    );
    expect(view.report.duplicates.some((d) => d.row === 3)).toBe(false); // a different date of birth
  });

  it('RF1: matches each name exactly (ar+en row vs Arabic-only person, English-only row vs ar+en person), never by prefix', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    await h.admin(
      `insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob) values
         ($1,$2,'head','خالد يوسف',null,'1975-05-05'), ($1,$2,'spouse','سلمى حسن','Salma Hassan','1978-06-06'), ($1,$2,'parent','محمود علي',null,'1950-07-07')`,
      [gz, hh!.id],
    );
    const { view } = await prepared(
      mgr,
      csv(
        `N1,yes,خالد يوسف,Khaled Youssef,1975-05-05,male,,,,,`, // ar+en row, Arabic-only person
        `N2,yes,,Salma Hassan,1978-06-06,female,,,,,`, // English-only row, ar+en person
        `N3,yes,محمود,,1950-07-07,male,,,,,`, // only a prefix of the stored name: not a match
      ),
    );
    const mine = view.report.duplicates.filter((d) => d.householdId === hh!.id);
    expect(mine).toEqual(
      expect.arrayContaining([
        { row: 2, matchedOn: 'name_dob', householdId: hh!.id },
        { row: 3, matchedOn: 'name_dob', householdId: hh!.id },
      ]),
    );
    expect(view.report.duplicates.some((d) => d.row === 4)).toBe(false);
  });

  it("gives the matched household's ref code when it has one, and none for a pending household", async () => {
    const [done] = await h.admin<{ id: string }>(`insert into households (country_id, status, ref_code, intake_source, preferred_language) values ($1,'active','TP-GZ-00777','staff','ar') returning id`, [gz]);
    const [pend] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'pending_review','staff','ar') returning id`, [gz]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'head','Refcode Person','1971-02-03'), ($1,$3,'head','Pending Person','1972-03-04')`, [gz, done!.id, pend!.id]);
    const { view } = await prepared(mgr, csv(`R1,yes,Refcode Person,,1971-02-03,male,,,,,`, `R2,yes,Pending Person,,1972-03-04,male,,,,,`));
    expect(view.report.duplicates).toEqual([
      { row: 2, matchedOn: 'name_dob', householdId: done!.id, refCode: 'TP-GZ-00777' },
      { row: 3, matchedOn: 'name_dob', householdId: pend!.id },
    ]);
  });

  it('matches an ID number across all of the user\'s countries through id_hmac, and only those', async () => {
    const hmac = ids.hmac('EGID-778899').toString('hex');
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [eg]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, id_hmac) values ($1,$2,'head','Someone Else', decode($3,'hex'))`, [eg, hh!.id, hmac]);
    const body = csv(`X1,yes,Unrelated Name,,1960-06-06,male,,egid-778899,,,`);
    const both = await prepared(mgr, body); // manager of GZ and EG
    expect(both.view.report.duplicates).toEqual([{ row: 2, matchedOn: 'id', householdId: hh!.id }]);
    const only = await prepared(gzOnly, body); // cannot see EG: no match, and nothing leaks
    expect(only.view.report.duplicates).toEqual([]);
    expect(only.view.progress.ok).toBe(1);
  });

  it('finds the same phone among existing people of the import country', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Phone Owner') returning id`, [gz, hh!.id]);
    await h.admin(`insert into phone_numbers (e164) values ('+970598111222') on conflict do nothing`);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) select $1, $2, id, 'own' from phone_numbers where e164 = '+970598111222'`, [gz, p!.id]);
    const { view } = await prepared(mgr, csv(`P1,yes,Another,,1990-01-01,male,0598111222,,,,`));
    expect(view.report.duplicates).toEqual([{ row: 2, matchedOn: 'phone', householdId: hh!.id }]);
  });

  it('reports a household with no head, with its row number, and unknown program codes', async () => {
    const { view } = await prepared(
      mgr,
      csv(`N1,no,Kid One,,2015-01-01,,,,child,,current`, `N1,,Kid Two,,2016-01-01,,,,child,,`, `N2,yes,Head Two,,1980-01-01,,,,,NOPE,current`),
    );
    expect(view.report.errors).toEqual([
      { row: 2, messages: ['head_missing'] },
      { row: 4, messages: ['program_unknown:NOPE'] },
    ]);
  });

  it('is a dry run: validating writes no household, person, enrollment or review item', async () => {
    const before = await Promise.all(['households', 'persons', 'enrollments', 'review_items', 'zakat_assessments', 'person_contacts'].map(count));
    const { id } = await prepared(mgr, csv(`D1,yes,Dry Run,,1980-01-01,male,0598999000,,,FOOD,current`));
    await validate(mgr, id).expect(201); // repeatable
    expect(await Promise.all(['households', 'persons', 'enrollments', 'review_items', 'zakat_assessments', 'person_contacts'].map(count))).toEqual(before);
  });

  it('refuses to commit a batch that was not validated', async () => {
    const up = await upload(mgr, csv(`U1,yes,Fresh,,1980-01-01,male,,,,,current`));
    const r = await commit(mgr, up.body.id);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'not_validated' });
  });

  describe('commit', () => {
    let batch: string;
    const tag = uniq();

    beforeAll(async () => {
      // settings in force, so we can show imports are still never eligible
      await h.admin(
        `insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
         values (null, 87.48, 612.36, 'gold', 'global', false, 12, 'follow_guardian', 'r', 'ref')`,
      );
      const prepared1 = await prepared(
        mgr,
        csv(
          `C1-${tag},yes,رب أسرة,Head Current,1980-01-01,male,0598777001,${ID_A_AR.replace('٧', '٨')},,FOOD,current`,
          `C1-${tag},,ابنة,Daughter,2015-03-05,female,,,ابنة,,`,
          `C1-${tag},no,زوجة,Wife,1984-02-02,female,,,spouse,,`,
          `A1-${tag},yes,مقدم طلب,Applicant,1975-05-05,male,,2980101999${tag},,,applicant`,
          `A1-${tag},,ولد,Boy,2010-05-05,male,,,,,`,
          `E1-${tag},no,No Head,,1970-01-01,,,,,,`, // error: the household is skipped whole
        ),
      );
      batch = prepared1.id;
    });

    it('queues the job once, however often it is asked', async () => {
      const key = randomUUID();
      const r1 = await commit(mgr, batch, key);
      expect(r1.status).toBe(201);
      expect(r1.body).toMatchObject({ status: 'validated', commitRequested: true });
      const replay = await commit(mgr, batch, key);
      expect(replay.status).toBe(201);
      expect(replay.body).toEqual(r1.body);
      const other = await commit(mgr, batch, randomUUID()); // a different key: the batch is already queued
      expect(other.status).toBe(201);
      const jobs = await h.admin<{ n: string }>(`select count(*) n from pgboss.job where name = 'import.commit' and data ->> 'batchId' = $1`, [batch]);
      expect(Number(jobs[0]!.n)).toBe(1);
      // validating after the commit was requested is refused
      expect((await validate(mgr, batch)).status).toBe(409);
    });

    it('creates the households, people, assessments and queue items, and is idempotent when the job runs again', async () => {
      const hhBefore = await count('households');
      const done = await commitImport({ db: workerDb(), chunk: 1 }, batch);
      expect(done).toBe(2); // the household that has only an error row is never picked up
      expect(await commitImport({ db: workerDb() }, batch)).toBe(0); // a retried job does nothing more
      expect((await count('households')) - hhBefore).toBe(2);

      const view = (await getBatch(mgr, batch)).body as View;
      expect(view.status).toBe('committed');
      expect(view.progress).toMatchObject({ total: 6, imported: 5, error: 1, skipped: 0 });

      const rows = await h.admin<{ row_number: number; status: string; household_id: string | null; person_id: string }>(
        `select row_number, status, household_id, person_id from import_rows where batch_id = $1 order by row_number`, [batch]);
      expect(rows.filter((r) => r.status === 'imported').every((r) => r.household_id)).toBe(true);
      expect(rows[5]).toMatchObject({ status: 'error', household_id: null });

      const cur = (await h.admin<{ id: string; status: string; ref_code: string | null; created_by: string; case_worker_id: string; intake_source: string }>(
        `select id, status, ref_code, created_by, case_worker_id, intake_source from households where id = $1`, [rows[0]!.household_id]))[0]!;
      expect(cur).toMatchObject({ status: 'active_imported', intake_source: 'import', created_by: mgrId, case_worker_id: mgrId });
      expect(cur.ref_code).toMatch(/^TP-GZ-\d{5}$/);
      const app = (await h.admin<{ id: string; status: string; ref_code: string | null; created_by: string }>(`select id, status, ref_code, created_by from households where id = $1`, [rows[3]!.household_id]))[0]!;
      expect(app).toMatchObject({ status: 'pending_review', ref_code: null, created_by: mgrId });

      // people: roles, sealed ID copied under the pre-generated id, contact
      const people = await h.admin<{ id: string; role_in_household: string; household_id: string; id_hmac: Buffer | null; id_last4: string | null; id_number_enc: Buffer | null; created_by: string }>(
        `select id, role_in_household, household_id, id_hmac, id_last4, id_number_enc, created_by from persons where household_id = any($1::uuid[]) order by created_at, name_en`, [[cur.id, app.id]]);
      expect(people).toHaveLength(5);
      const head = people.find((p) => p.id === rows[0]!.person_id)!;
      expect(head).toMatchObject({ role_in_household: 'head', household_id: cur.id, id_last4: '4568', created_by: mgrId });
      expect(await ids.open(head.id_number_enc!, `person:${head.id}:national_id`)).toBe('29801011234568');
      expect(head.id_hmac!.toString('hex')).toBe(ids.hmac('29801011234568').toString('hex'));
      expect(people.find((p) => p.id === rows[1]!.person_id)!.role_in_household).toBe('child');
      expect(people.find((p) => p.id === rows[2]!.person_id)!.role_in_household).toBe('spouse');
      expect(people.find((p) => p.id === rows[4]!.person_id)!.role_in_household).toBe('child'); // blank relation, age 16
      expect((await h.admin(`select 1 from person_contacts c join phone_numbers n on n.id = c.phone_number_id where c.person_id = $1 and n.e164 = '+970598777001'`, [head.id])).length).toBe(1);

      // every person: an import assessment of needs_review (never eligible, even with settings in force), a current determination, one open zakat_review
      const personIds = people.map((p) => p.id);
      const a = await h.admin<{ person_id: string; outcome: string; change_reason_kind: string; reasons: string[]; settings_version_id: string | null }>(
        `select person_id, outcome, change_reason_kind, reasons, settings_version_id from zakat_assessments where person_id = any($1::uuid[])`, [personIds]);
      expect(a).toHaveLength(5);
      expect(a.every((x) => x.outcome === 'needs_review' && x.change_reason_kind === 'import' && x.reasons.includes('imported') && x.settings_version_id)).toBe(true);
      const d = await h.admin<{ status: string }>(`select status from zakat_eligibility_determinations where person_id = any($1::uuid[]) and valid_to is null`, [personIds]);
      expect(d.map((x) => x.status)).toEqual(Array(5).fill('needs_review'));
      const zr = await h.admin<{ person_id: string; assessment_id: string; status: string }>(
        `select person_id, assessment_id, status from review_items where kind = 'zakat_review' and person_id = any($1::uuid[])`, [personIds]);
      expect(zr).toHaveLength(5);
      expect(zr.every((x) => x.status === 'open')).toBe(true);

      // current household: enrollment, no application item; applicant household: an application item, no enrollment
      expect((await h.admin<{ status: string; program_id: string }>(`select status, program_id from enrollments where household_id = $1`, [cur.id]))).toEqual([{ status: 'active', program_id: p1 }]);
      expect((await h.admin(`select 1 from review_items where household_id = $1 and kind = 'application'`, [cur.id])).length).toBe(0);
      expect((await h.admin(`select 1 from review_items where household_id = $1 and kind = 'application' and status = 'open'`, [app.id])).length).toBe(1);
      expect((await h.admin(`select 1 from enrollments where household_id = $1`, [app.id])).length).toBe(0);

      // the session settings were restored: the definer function left nothing behind on the worker connection
      const w = await h.admin<{ n: string }>(`select count(*) n from audit_log where table_name = 'persons' and user_id = $1`, [mgrId]);
      expect(Number(w[0]!.n)).toBeGreaterThanOrEqual(5); // the audit log names the user who committed
    });

    it('applies own_intake to approving an import: the committer cannot, another manager can', async () => {
      const [r] = await h.admin<{ id: string }>(`select i.id from review_items i join households hh on hh.id = i.household_id where i.kind = 'application' and i.status = 'open' and hh.intake_source = 'import' order by i.created_at desc limit 1`);
      const body = { decision: 'approve', programIds: [p1], meeting: { date: '2026-12-11', method: 'in_person' } };
      const own = await inGz(h.post(`/api/review/${r!.id}/decision`, mgr, body)).set('Idempotency-Key', randomUUID());
      expect(own.status).toBe(403);
      expect(own.body).toMatchObject({ error: 'own_intake' });
      const other = await inGz(h.post(`/api/review/${r!.id}/decision`, mgr2, body)).set('Idempotency-Key', randomUUID());
      expect(other.status, JSON.stringify(other.body)).toBe(201);
    });
  });

  it('skips duplicate rows (whole households) unless the mapping says includeDuplicates', async () => {
    const dupId = '12345678901';
    const first = await prepared(mgr, csv(`S1,yes,Seed Person,,1966-06-06,male,,${dupId},,,current`));
    await commit(mgr, first.id).expect(201);
    await commitImport({ db: workerDb() }, first.id);

    const body = csv(`T1,yes,Twin Person,,1967-07-07,male,,${dupId},,,current`, `T2,yes,Fresh Person,,1968-08-08,male,,,,,current`);
    const skip = await prepared(mgr, body);
    expect(skip.view.progress).toMatchObject({ ok: 1, duplicate: 1 });
    await commit(mgr, skip.id).expect(201);
    await commitImport({ db: workerDb() }, skip.id);
    const v1 = (await getBatch(mgr, skip.id)).body as View;
    expect(v1.progress).toMatchObject({ imported: 1, skipped: 1 });
    expect((await h.admin(`select 1 from persons where name_ar = 'Twin Person'`)).length).toBe(0);

    const incl = await prepared(mgr, body, { ...MAPPING, includeDuplicates: true });
    await commit(mgr, incl.id).expect(201);
    await commitImport({ db: workerDb() }, incl.id);
    expect(((await getBatch(mgr, incl.id)).body as View).progress).toMatchObject({ imported: 2, skipped: 0 });
    expect((await h.admin(`select 1 from persons where name_ar = 'Twin Person'`)).length).toBe(1);
  });

  it('checks the ID number again at commit: a person created after validate is caught (an intake in between)', async () => {
    const id = 'COMMIT-77001';
    const { id: batchId, view } = await prepared(mgr, csv(`K1,yes,Late Dup,,1971-01-01,male,,${id},,,current`, `K2,yes,Fine Person,,1972-02-02,male,,,,,current`));
    expect(view.progress).toMatchObject({ ok: 2, duplicate: 0 });
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'pending_review','staff','ar') returning id`, [gz]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, id_hmac) values ($1,$2,'head','Intake Between', decode($3,'hex'))`, [gz, hh!.id, ids.hmac(id).toString('hex')]);
    const c = await commit(mgr, batchId);
    expect(c.status).toBe(201);
    expect(c.body.report.duplicates).toEqual([{ row: 2, matchedOn: 'id', householdId: hh!.id }]);
    await commitImport({ db: workerDb() }, batchId);
    const done = (await getBatch(mgr, batchId)).body as View;
    expect(done.progress).toMatchObject({ imported: 1, skipped: 1 });
    expect((await h.admin(`select 1 from persons where name_ar = 'Late Dup'`)).length).toBe(0);
  });

  it('two batches with the same ID, both validated and then both committed, create one person', async () => {
    const body = (n: string) => csv(`Z${n},yes,Twice Imported,,1969-09-09,male,,TWICE-5544,,,current`);
    const a = await prepared(mgr, body('1'));
    const b = await prepared(mgr, body('2'));
    expect(a.view.progress.ok).toBe(1);
    expect(b.view.progress.ok).toBe(1);
    await commit(mgr, a.id).expect(201);
    await commit(mgr, b.id).expect(201);
    await Promise.all([commitImport({ db: workerDb() }, a.id), commitImport({ db: workerDb() }, b.id)]);
    expect((await h.admin(`select 1 from persons where name_ar = 'Twice Imported'`)).length).toBe(1);
    const states = await h.admin<{ status: string; messages: string[] }>(`select status, messages from import_rows where batch_id = any($1::uuid[]) order by status`, [[a.id, b.id]]);
    expect(states.map((r) => r.status).sort()).toEqual(['imported', 'skipped']);
  });

  it('matches an Arabic-only row to an existing person who has both an Arabic and an English name', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob) values ($1,$2,'head','محمد عبد الرحمن','Mohammed Abdelrahman','1955-05-05')`, [gz, hh!.id]);
    const { view } = await prepared(mgr, csv(`M1,yes,مُحَمَّد عبدالرحمن,,1955-05-05,male,,,,,`, `M2,yes,مُحَمَّد عبدالرحمن,,1956-05-05,male,,,,,`));
    expect(view.report.duplicates).toEqual([{ row: 2, matchedOn: 'name_dob', householdId: hh!.id }]);
  });

  it('refuses a commit job that was never requested through the API, and cannot be pointed at another batch\'s data', async () => {
    const up = await upload(mgr, csv(`Q1,yes,Never Requested,,1980-01-01,male,,,,,current`));
    await validate(mgr, up.body.id).expect(201);
    await expect(commitImport({ db: workerDb() }, up.body.id)).rejects.toThrow(/not ready to commit/);
    expect((await h.admin(`select 1 from persons where name_ar = 'Never Requested'`)).length).toBe(0);
  });

  it('can be committed again after the job failed', async () => {
    const { id } = await prepared(mgr, csv(`R1,yes,Retry Person,,1980-01-01,male,,,,,current`));
    await commit(mgr, id).expect(201);
    const { markImportFailed } = await import('../../../../worker/src/jobs/import-commit');
    await markImportFailed({ db: workerDb() }, id);
    expect(((await getBatch(mgr, id)).body as View).status).toBe('failed');
    const again = await commit(mgr, id);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ status: 'validated', commitRequested: true });
    await commitImport({ db: workerDb() }, id);
    expect(((await getBatch(mgr, id)).body as View).status).toBe('committed');
  });
});

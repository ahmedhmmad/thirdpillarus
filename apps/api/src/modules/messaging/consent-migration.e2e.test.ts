import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { commitImport } from '../../../../worker/src/jobs/import-commit';
import { runConsentMigration } from '../../../../worker/src/jobs/consent-migration';
import { CONSENT_MIGRATION_FLAG, consentMigrationEnvFrom, type ConsentMigrationEnv } from './consent-migration.service';

type H = Awaited<ReturnType<typeof startHarness>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;

const CUTOFF = '2026-06-01';
const OLD = '2026-01-01'; // before the cutoff
const LATE = '2026-09-01'; // after it

/** The environment the run endpoint sees; each test sets it. */
const env = { production: false, flag: false };
const fakeEnv: ConsentMigrationEnv = { isProduction: () => env.production, authorized: () => Promise.resolve(env.flag) };

describe('legacy consent migration', () => {
  let h: H;
  let n = 0;
  let letters = 0;

  const workerDb = () => h.db.asRole('app_worker');

  /** One country with its own System Admin: every test counts only its own fixture. */
  async function scenario() {
    letters += 1;
    const code = `${String.fromCharCode(65 + Math.floor(letters / 26))}${String.fromCharCode(65 + (letters % 26))}`;
    const country = (await h.admin<{ id: string }>(
      `insert into countries (code, name_ar, name_en, currency, phone_code, time_zone) values ($1, $2, $3, 'ILS', '+970', 'Asia/Gaza') returning id`, [code, `بلد ${code}`, `Country ${code}`]))[0]!.id;
    const u = await h.newUser([[country, 'system_admin']]);
    const sa = await h.login(u);
    const household = async (status = 'active') =>
      (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,$2,'single_mother','staff','ar',$3) returning id`, [country, status, `TP-${code}-${String(++n).padStart(5, '0')}`]))[0]!.id;
    const person = async (hh: string, o: { created?: string; deceased?: boolean } = {}) =>
      (await h.admin<{ id: string }>(
        `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, created_at, deceased) values ($1,$2,'head',$3,'1985-01-01','female',$4,$5) returning id`,
        [country, hh, `P-${randomUUID().slice(0, 6)}`, o.created ?? OLD, o.deceased ?? false]))[0]!.id;
    const phone = async (e164?: string) => {
      const v = e164 ?? `+970599${String(++n).padStart(6, '0')}`;
      return (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [v]))[0]!.id;
    };
    const link = (personId: string, phoneId: string, o: { role?: string; created?: string } = {}) =>
      h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role, created_at) values ($1,$2,$3,$4,$5)`, [country, personId, phoneId, o.role ?? 'own', o.created ?? OLD]);
    /** A household with one head on one own number. */
    const simple = async (o: { status?: string; created?: string; e164?: string; contactCreated?: string; role?: string } = {}) => {
      const hh = await household(o.status);
      const p = await person(hh, { created: o.created });
      const ph = await phone(o.e164);
      await link(p, ph, { created: o.contactCreated, role: o.role });
      return { hh, p, ph };
    };
    const dry = (body: Any = {}, s: Session = sa) => h.post('/api/consent-migration/dry-run', s, { countryId: country, cutoff: CUTOFF, ...body });
    const run = (dryRunId: string, confirm: string, s: Session = sa) => h.post('/api/consent-migration/run', s, { dryRunId, confirm });
    const events = (personId: string) => h.admin<Any>(`select *, consented_on::text as consented_day from messaging_consents where person_id = $1 order by id`, [personId]);
    const countAll = async (table: string) => Number((await h.admin<{ n: string }>(`select count(*) n from ${table} where country_id = $1`, [country]))[0]!.n);
    /** dry run, authorize with the typed count, and run the worker job. */
    const execute = async (body: Any = {}) => {
      const d = await dry(body).expect(200);
      const r = await run(d.body.dryRunId, `RUN ${d.body.summary.toGrant}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const out = await runConsentMigration({ db: workerDb(), log: () => undefined }, d.body.dryRunId);
      return { id: d.body.dryRunId as string, dry: d.body, out };
    };
    return { country, u, sa, household, person, phone, link, simple, dry, run, events, countAll, execute };
  }

  beforeAll(async () => {
    h = await startHarness({ consentMigrationEnv: fakeEnv });
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('dry run writes nothing (row counts before == after) and returns the categories with masked samples', async () => {
    const s = await scenario();
    const good = await s.simple();
    await s.simple({ status: 'denied' }); // not a beneficiary status
    const noPhone = await s.household();
    await s.person(noPhone);
    const bad = await s.simple({ e164: '+97012' }); // not a valid number
    await s.simple({ created: LATE }); // registered after the cutoff
    await s.simple({ contactCreated: LATE }); // number added after the cutoff
    const dead = await s.household();
    const deadP = await s.person(dead, { deceased: true });
    await s.link(deadP, await s.phone());
    const tables = ['messaging_consents', 'consent_exceptions'];
    const before = await Promise.all(tables.map((t) => s.countAll(t)));
    const batchesBefore = Number((await h.admin<{ n: string }>(`select count(*) n from consent_migration_batches`))[0]!.n);

    const res = await s.dry().expect(200);
    expect(await Promise.all(tables.map((t) => s.countAll(t)))).toEqual(before);
    expect(Number((await h.admin<{ n: string }>(`select count(*) n from consent_migration_batches`))[0]!.n)).toBe(batchesBefore + 1); // the dry run itself
    expect((await h.admin<Any>(`select status, run_requested_at from consent_migration_batches where id = $1`, [res.body.dryRunId]))[0]).toMatchObject({ status: 'dry_run', run_requested_at: null });

    expect(res.body.summary).toMatchObject({
      totalBeneficiaries: 6, eligible: 3, toGrant: 1, missingPhone: 1, invalidPhone: 1, notEligible: 3, alreadyConsented: 0, optedOut: 0, sharedAcrossHouseholds: 0,
    });
    expect(res.body.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.csv).toContain(good.p);
    expect(res.body.csv).toContain('+970 59 •••'); // masked: no full number leaves the API
    expect(res.body.csv).not.toContain('+970599');
    expect(res.body.csv).toContain(bad.p);
    const list = await h.get(`/api/consent-migration/dry-runs/${res.body.dryRunId}/list?category=invalid_phone`, s.sa).expect(200);
    expect(list.body.count).toBe(1);
    expect(list.body.csv).toContain(bad.p);
  });

  it('the cutoff cannot be in the future, and a country must be named when several are open', async () => {
    const s = await scenario();
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    expect((await s.dry({ cutoff: future })).body.error).toBe('cutoff_in_future');
    expect((await s.dry({ evidence: { description: 'x', date: '2026-07-01' } })).body.error).toBe('evidence_after_cutoff');
    const both = await h.newUser([[s.country, 'system_admin'], [h.country('GZ'), 'system_admin']]);
    const res = await h.post('/api/consent-migration/dry-run', await h.login(both), { cutoff: CUTOFF });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('migration_country_required');
  });

  it('run grants legacy_consent events dated by the evidence, recorded now, and a second run adds 0 events', async () => {
    const s = await scenario();
    const a = await s.simple();
    const first = await s.execute({ evidence: { description: 'Paper registration forms 2024', reference: 'BOX-7', date: '2026-02-03' } });
    expect(first.out).toEqual({ events: 1, exceptions: 0 });
    const ev = await s.events(a.p);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ status: 'granted', source: 'legacy_consent', batch_id: first.id, phone_number_id: a.ph });
    expect([...ev[0]!.purposes].sort()).toEqual(['application_updates', 'assistance_notifications', 'digital_id']);
    expect([...ev[0]!.channels].sort()).toEqual(['sms', 'whatsapp']);
    expect(ev[0]!.consented_day).toBe('2026-02-03'); // the evidence date
    expect(new Date(ev[0]!.recorded_at).getTime()).toBeGreaterThan(Date.now() - 120_000); // the migration time
    expect(ev[0]!.evidence).toMatchObject({ description: 'Paper registration forms 2024', reference: 'BOX-7' });
    expect((await h.admin<Any>(`select status, applied_at from consent_migration_batches where id = $1`, [first.id]))[0]).toMatchObject({ status: 'applied' });

    // the same worker job again, the same endpoint again, and a brand new dry run with the same cutoff: nothing more is written
    const total = await s.countAll('messaging_consents');
    expect(await runConsentMigration({ db: workerDb(), log: () => undefined }, first.id)).toEqual({ events: 0, exceptions: 0 } satisfies Any);
    expect(await s.countAll('messaging_consents')).toBe(total);
    const again = await s.dry().expect(200);
    expect(again.body.summary).toMatchObject({ toGrant: 0, alreadyConsented: 1 });
    expect((await s.run(again.body.dryRunId, 'RUN 0')).body.error).toBe('nothing_to_run');
    expect(await s.countAll('messaging_consents')).toBe(total);
  });

  it('an opted-out person is skipped and counted; a partial opt-out keeps the other channel grantable', async () => {
    const s = await scenario();
    const out = await s.simple();
    const wa = await s.simple();
    const staffWithdraw = (p: string, ph: string, channels: string[], purposes: string[]) =>
      h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn',$4,$5,'staff_withdrawal')`, [s.country, p, ph, purposes, channels]);
    await staffWithdraw(out.p, out.ph, ['whatsapp', 'sms'], ['application_updates', 'digital_id', 'assistance_notifications']);
    await staffWithdraw(wa.p, wa.ph, ['whatsapp'], ['application_updates']);
    // the number of a third person stopped on whatsapp (STOP reply)
    const stopped = await s.simple();
    await h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp}','stop_reply')`, [s.country, stopped.p, stopped.ph]);

    const d = await s.dry().expect(200);
    expect(d.body.summary).toMatchObject({ optedOut: 1, toGrant: 2, partlyOptedOutTuples: 1 + 3 });
    await s.run(d.body.dryRunId, 'RUN 2').expect(200);
    await runConsentMigration({ db: workerDb(), log: () => undefined }, d.body.dryRunId);

    expect((await s.events(out.p)).filter((e) => e.source === 'legacy_consent')).toHaveLength(0);
    const partial = (await s.events(wa.p)).filter((e) => e.source === 'legacy_consent');
    expect(partial.map((e) => [e.channels.join(), [...e.purposes].sort().join()]).sort()).toEqual([
      ['sms', 'application_updates,assistance_notifications,digital_id'],
      ['whatsapp', 'assistance_notifications,digital_id'],
    ].sort());
    const afterStop = (await s.events(stopped.p)).filter((e) => e.source === 'legacy_consent');
    expect(afterStop).toHaveLength(1); // the stopped channel is not re-granted: sms only
    expect(afterStop[0]!.channels).toEqual(['sms']);
  });

  it('a number shared across two households opens one exception and grants nothing; within one household it is granted per person', async () => {
    const s = await scenario();
    const shared = await s.phone();
    const hh1 = await s.household();
    const hh2 = await s.household();
    const p1 = await s.person(hh1);
    const p2 = await s.person(hh2);
    await s.link(p1, shared);
    await s.link(p2, shared);
    const within = await s.household();
    const w1 = await s.person(within);
    const w2 = await s.person(within);
    const famPhone = await s.phone();
    await s.link(w1, famPhone);
    await s.link(w2, famPhone);
    const relative = await s.simple({ role: 'relative' });

    const d = await s.dry().expect(200);
    expect(d.body.summary).toMatchObject({ sharedAcrossHouseholds: 2, sharedAcrossNumbers: 1, sharedWithinHousehold: 2, toGrant: 2, relativeNumber: 1 });
    const exBefore = await s.countAll('consent_exceptions');
    await s.run(d.body.dryRunId, 'RUN 2').expect(200);
    const out = await runConsentMigration({ db: workerDb(), log: () => undefined }, d.body.dryRunId);
    expect(out).toEqual({ events: 2, exceptions: 2 });
    expect(await s.countAll('consent_exceptions')).toBe(exBefore + 2);

    for (const p of [p1, p2, relative.p]) expect(await s.events(p)).toHaveLength(0); // nothing granted
    for (const p of [w1, w2]) expect((await s.events(p)).filter((e) => e.source === 'legacy_consent')).toHaveLength(1);
    const ex = await h.admin<Any>(`select * from consent_exceptions where country_id = $1 and batch_id = $2 order by kind`, [s.country, d.body.dryRunId]);
    expect(ex.map((e) => [e.kind, e.status])).toEqual([['relative_number', 'open'], ['shared_across_households', 'open']]);
    expect(ex[1]!.household_ids.sort()).toEqual([hh1, hh2].sort());
    expect(ex[1]!.detail.persons).toHaveLength(2);

    // a repeated job opens no second exception
    await runConsentMigration({ db: workerDb(), log: () => undefined }, d.body.dryRunId);
    expect(await s.countAll('consent_exceptions')).toBe(exBefore + 2);
  });

  it('staff resolve a shared-number exception: grant one person within the evidence scope, decline the other; nobody is re-registered', async () => {
    const s = await scenario();
    const shared = await s.phone();
    const p1 = await s.person(await s.household());
    const p2 = await s.person(await s.household());
    await s.link(p1, shared);
    await s.link(p2, shared);
    const run = await s.execute({ purposes: ['application_updates', 'digital_id'] });
    const mgr = await h.login(await h.newUser([[s.country, 'country_manager']]));
    const caseWorker = await h.login(await h.newUser([[s.country, 'case_worker']]));
    const inCountry = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', s.country);

    expect((await inCountry(h.get('/api/consent-exceptions', caseWorker))).status).toBe(403);
    const list = await inCountry(h.get('/api/consent-exceptions?status=open', mgr)).expect(200);
    const ex = list.body.find((e: Any) => e.kind === 'shared_across_households');
    expect(ex.maskedPhone).toMatch(/^\+970 59 •••/);
    expect(ex.persons.map((p: Any) => p.personId).sort()).toEqual([p1, p2].sort());
    expect(JSON.stringify(ex)).not.toContain('+970599');

    // wrong decisions are refused with a reason
    const bad = await inCountry(h.post('/api/consent-exceptions', mgr, { exceptionId: ex.id, arrangement: 'shared_family_phone', decisions: [{ personId: p1, grant: true }] }));
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe('exception_decision_missing');
    // a person who is not on the item, and a decision twice, are refused with their own code
    const stranger = await inCountry(h.post('/api/consent-exceptions', mgr, { exceptionId: ex.id, arrangement: 'other', decisions: [{ personId: randomUUID(), grant: true }] }));
    expect(stranger.body.error).toBe('exception_person_not_listed');
    expect(await s.events(p1)).toHaveLength(0);

    const ok = await inCountry(h.post('/api/consent-exceptions', mgr, {
      exceptionId: ex.id, arrangement: 'shared_family_phone', note: 'one family phone',
      decisions: [{ personId: p1, grant: true }, { personId: p2, grant: false }],
    }));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'resolved', resolution: { arrangement: 'shared_family_phone', granted: 1 } });
    // the note stays with the item and does not reach the audit log (0114)
    expect(ok.body.resolution.note).toBe('one family phone');
    expect(await h.admin(`select 1 from audit_log where audit_log::text like '%one family phone%'`)).toEqual([]);
    const ev = await s.events(p1);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ source: 'legacy_consent', batch_id: run.id, status: 'granted' });
    expect([...ev[0]!.purposes].sort()).toEqual(['application_updates', 'digital_id']); // the batch's scope, not more
    expect(await s.events(p2)).toHaveLength(0);
    expect((await inCountry(h.post('/api/consent-exceptions', mgr, { exceptionId: ex.id, arrangement: 'other', decisions: [] }))).body.error).toBe('exception_already_resolved');
    // the next dry run reads the reviewed number as reviewed, not as a new exception
    const next = await s.dry().expect(200);
    expect(next.body.summary).toMatchObject({ exceptionResolved: 2, alreadyConsented: 0, sharedAcrossHouseholds: 0 });
  });

  it('undo appends withdrawn events with legacy_undo and leaves the original events; a later grant by someone else is not undone; a second undo adds 0', async () => {
    const s = await scenario();
    const a = await s.simple();
    const b = await s.simple();
    const run = await s.execute();
    const before = await h.admin<Any>(`select * from messaging_consents where batch_id = $1 order by id`, [run.id]);
    expect(before).toHaveLength(2);
    // b has since withdrawn WhatsApp for application_updates by themselves (a newer event): undo must not touch that tuple twice
    await h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp}','staff_withdrawal')`, [s.country, b.p, b.ph]);

    expect((await h.post(`/api/consent-migration/batches/${run.id}/undo`, s.sa, {})).status).toBe(422); // a reason is needed
    const undo = await h.post(`/api/consent-migration/batches/${run.id}/undo`, s.sa, { reason: 'wrong evidence' });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.batch.undone).toBe(true);

    const after = await h.admin<Any>(`select * from messaging_consents where batch_id = $1 order by id`, [run.id]);
    expect(after.slice(0, 2).map((e) => e.id)).toEqual(before.map((e) => e.id)); // the originals are still there, unchanged
    expect(after.slice(0, 2).every((e) => e.status === 'granted' && e.source === 'legacy_consent')).toBe(true);
    const undone = after.slice(2);
    expect(undone.length).toBeGreaterThan(0);
    expect(undone.every((e) => e.status === 'withdrawn' && e.source === 'legacy_undo' && e.batch_id === run.id)).toBe(true);
    // nothing of this batch is in force any more
    const live = await h.admin<Any>(`select * from current_messaging_consent where person_id = any ($1) and status = 'granted'`, [[a.p, b.p]]);
    expect(live).toHaveLength(0);
    // b's whatsapp application_updates was already withdrawn: the undo wrote no second withdrawal for it
    const bWa = undone.filter((e) => e.person_id === b.p && e.channels.includes('whatsapp'));
    expect(bWa.every((e) => !e.purposes.includes('application_updates'))).toBe(true);

    const count = (await h.admin<Any>(`select count(*)::int n from messaging_consents`))[0]!.n;
    const second = await h.post(`/api/consent-migration/batches/${run.id}/undo`, s.sa, { reason: 'again' });
    expect(second.body.withdrawn).toBe(0);
    expect((await h.admin<Any>(`select count(*)::int n from messaging_consents`))[0]!.n).toBe(count);
    // events are append-only: nothing deletes them, even for the owner
    await expect(h.admin(`delete from messaging_consents where batch_id = $1`, [run.id])).rejects.toThrow(/append-only/);
    // and a batch that was undone is never re-granted by a new run with the same cutoff
    expect((await s.dry().expect(200)).body.summary).toMatchObject({ toGrant: 0, optedOut: 2 });
    // listing
    const batches = await h.get('/api/consent-migration/batches', s.sa).expect(200);
    expect(batches.body.find((x: Any) => x.id === run.id)).toMatchObject({ status: 'applied', undone: true, events: { granted: 2 } });
  });

  it('a dry run is refused when the data changed since (dry_run_stale) and when the confirmation is wrong', async () => {
    const s = await scenario();
    await s.simple();
    const d = await s.dry().expect(200);
    const wrong = await s.run(d.body.dryRunId, 'RUN 5');
    expect(wrong.status).toBe(422);
    expect(wrong.body).toMatchObject({ error: 'confirm_mismatch', params: { expected: 'RUN 1' } });
    await s.simple(); // someone is registered (before the cutoff, as a late data fix) after the dry run
    const stale = await s.run(d.body.dryRunId, 'RUN 1');
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('dry_run_stale');
    expect(await s.countAll('messaging_consents')).toBe(0);
    // a newer dry run supersedes the older one
    const fresh = await s.dry().expect(200);
    expect((await s.run(d.body.dryRunId, 'RUN 1')).body.error).toMatch(/dry_run_not_runnable|dry_run_stale/);
    expect((await s.run(fresh.body.dryRunId, 'RUN 2')).status).toBe(200);
  });

  it('only a System Admin may use it; a Country Manager is refused', async () => {
    const s = await scenario();
    const mgr = await h.login(await h.newUser([[s.country, 'country_manager']]));
    expect((await s.dry({}, mgr)).status).toBe(403);
    expect((await h.get('/api/consent-migration/batches', mgr)).status).toBe(403);
    expect((await h.post('/api/consent-migration/run', mgr, { dryRunId: randomUUID(), confirm: 'RUN 1' })).status).toBe(403);
  });

  it('production without the flag -> 403 production_not_authorized; with it the run works', async () => {
    const s = await scenario();
    await s.simple();
    const d = await s.dry().expect(200);
    env.production = true;
    try {
      env.flag = false;
      const refused = await s.run(d.body.dryRunId, 'RUN 1');
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe('production_not_authorized');
      expect((await h.admin<Any>(`select run_requested_at from consent_migration_batches where id = $1`, [d.body.dryRunId]))[0]!.run_requested_at).toBeNull();
      // the dry run is not production-gated: it writes nothing
      expect((await s.dry()).status).toBe(200);
      env.flag = true;
      expect((await s.run((await s.dry().expect(200)).body.dryRunId, 'RUN 1')).status).toBe(200);
    } finally {
      env.production = false;
      env.flag = false;
    }
  });

  it('the real production guard reads /bms/consent-migration-authorized through the secret source and fails closed', async () => {
    const asks: string[] = [];
    const prod = (value: string | Error) => consentMigrationEnvFrom({ get: (name) => { asks.push(name); return value instanceof Error ? Promise.reject(value) : Promise.resolve([value]); } }, { NODE_ENV: 'production' });
    expect(prod('true').isProduction()).toBe(true);
    expect(await prod('true').authorized()).toBe(true);
    expect(asks).toEqual([CONSENT_MIGRATION_FLAG]);
    expect(await prod('false').authorized()).toBe(false);
    expect(await prod(new Error('ParameterNotFound')).authorized()).toBe(false);
    expect(consentMigrationEnvFrom({ get: () => Promise.resolve([]) }, { NODE_ENV: 'test' }).isProduction()).toBe(false);
  });

  // ---- imports carry consent
  describe('import consent', () => {
    const HEADER = 'hh,head,name_en,dob,phone,consent';
    const MAPPING = { includeDuplicates: true, columns: { householdKey: 'hh', isHead: 'head', nameEn: 'name_en', dob: 'dob', phone: 'phone', status: 'status', messagingConsent: 'consent' } };
    const importCsv = async (s: Awaited<ReturnType<typeof scenario>>, lines: string[], withConsentColumn = true) => {
      const mapping = withConsentColumn ? MAPPING : { ...MAPPING, columns: { ...MAPPING.columns, messagingConsent: undefined } };
      const header = `${HEADER},status`;
      const up = await h.withOrigin(h.http().post(`/api/imports?fileName=p.csv&mapping=${encodeURIComponent(JSON.stringify(mapping))}`))
        .set('Cookie', `bms_session=${s.sa.session}; bms_csrf=${s.sa.csrf}`).set('x-csrf-token', s.sa.csrf).set('x-country-id', s.country).set('Content-Type', 'text/csv')
        .send([header, ...lines.map((l) => `${l},current`)].join('\n'));
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const v = await h.post(`/api/imports/${up.body.id}/validate`, s.sa).set('x-country-id', s.country);
      expect(v.status, JSON.stringify(v.body)).toBe(201);
      return { id: up.body.id as string, view: v.body as Any };
    };
    const commit = async (s: Awaited<ReturnType<typeof scenario>>, id: string) => {
      await h.post(`/api/imports/${id}/commit`, s.sa).set('x-country-id', s.country).set('Idempotency-Key', randomUUID()).expect(201);
      await commitImport({ db: workerDb() }, id);
    };
    const personByName = async (name: string) => (await h.admin<{ id: string }>(`select id from persons where name_en = $1`, [name]))[0]!.id;

    it('import with consent column records import events with the evidence date; import without it records nothing; import never overrides a withdrawal', async () => {
      const s = await scenario();
      const stoppedPhone = '+970599800003';
      // someone else's STOP on whatsapp for a number the file will give to a new person
      const old = await s.person(await s.household());
      const oldPhone = await s.phone(stoppedPhone);
      await s.link(old, oldPhone);
      await h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp}','stop_reply')`, [s.country, old, oldPhone]);

      const { id, view } = await importCsv(s, [
        'A,yes,Imp With,1980-01-01,0599800001,2025-03-04',
        'B,yes,Imp Without,1981-01-01,0599800002,',
        'C,yes,Imp Stopped,1982-01-01,0599800003,2025-05-06',
        'D,yes,Imp No,1983-01-01,0599800004,no',
      ]);
      expect(view.report.errors).toEqual([]);
      await commit(s, id);

      const withConsent = await s.events(await personByName('Imp With'));
      expect(withConsent).toHaveLength(1);
      expect(withConsent[0]).toMatchObject({ status: 'granted', source: 'import_evidence' });
      expect(withConsent[0]!.consented_day).toBe('2025-03-04'); // the evidence date from the file
      expect([...withConsent[0]!.channels].sort()).toEqual(['sms', 'whatsapp']);
      expect([...withConsent[0]!.purposes].sort()).toEqual(['application_updates', 'assistance_notifications', 'digital_id']);
      expect(withConsent[0]!.evidence).toMatchObject({ importBatchId: id });
      expect(await s.events(await personByName('Imp Without'))).toHaveLength(0); // no assumed consent
      expect(await s.events(await personByName('Imp No'))).toHaveLength(0);
      const stopped = await s.events(await personByName('Imp Stopped'));
      expect(stopped).toHaveLength(1);
      expect(stopped[0]!.channels).toEqual(['sms']); // whatsapp is stopped on that number: not overridden
      // and the STOP is still the newest word on whatsapp
      expect((await h.admin<Any>(`select app.messaging_number_stopped($1, 'whatsapp') as s`, [oldPhone]))[0]!.s).toBe(true);
    });

    it('an import without the consent column records nothing; a yes without a date, an unreal date or a date without a phone is an error', async () => {
      const s = await scenario();
      const plain = await importCsv(s, ['A,yes,Plain One,1980-01-01,+970599810001,2025-03-04'], false);
      expect(plain.view.report.errors).toEqual([]);
      await commit(s, plain.id);
      expect(await s.events(await personByName('Plain One'))).toHaveLength(0);

      const bad = await importCsv(s, [
        'E,yes,Yes Only,1980-01-01,+970599810002,yes',
        'F,yes,Bad Date,1980-01-01,+970599810003,31/31/2025',
        'G,yes,No Phone,1980-01-01,,2025-03-04',
        'H,yes,Future,1980-01-01,+970599810004,2999-01-01',
      ]);
      const msgs = Object.fromEntries(bad.view.report.errors.map((e: Any) => [e.row, e.messages]));
      expect(msgs[2]).toContain('consent_date_required');
      expect(msgs[3]).toContain('consent_date_invalid');
      expect(msgs[4]).toContain('consent_phone_required');
      expect(msgs[5]).toContain('consent_date_invalid');
    });
  });
});

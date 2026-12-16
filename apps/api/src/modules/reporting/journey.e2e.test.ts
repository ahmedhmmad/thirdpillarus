import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PgBoss } from 'pg-boss';
import { DashboardResponseSchema, REPORT_REFRESH_QUEUE } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { createBoss, startBoss } from '../../../../worker/src/boss';
import { runReportRefresh } from '../../../../worker/src/jobs/report-refresh';
import { runReportPdf } from '../../../../worker/src/jobs/report-pdf';
import { runPendingRateSweep } from '../../../../worker/src/jobs/pending-rate-sweep';
import { renderPdf } from '../../../../worker/src/pdf/render-pdf';
import { FakeS3 } from '../../../../worker/src/jobs/report-export-fixtures';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Phase 4a end to end: assistance (a pending-rate event and the reversal of an event from the previous month), a closed
 * distribution, the refresh, the dashboard, a frozen PDF export rendered by the worker's own functions into a fake S3, the
 * audit trail, a confirmed rate and the pending-rate sweep, and finally the lock. Real database and real Chromium.
 */
describe('Phase 4a dashboard and exports journey', () => {
  let h: H;
  let boss: PgBoss;
  let gz: string;
  let today: string;
  let prevMonthDay: string;
  let caseWorker: Session;
  let cm: Session;
  let finance: Session;
  let programId: string;
  let worker: ReturnType<H['db']['asRole']>;
  const s3 = new FakeS3();
  const logs: Record<string, unknown>[] = [];
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const dashboard = async () =>
    DashboardResponseSchema.parse((await inGz(h.get(`/api/dashboard?countryIds=${gz}&period=month`, cm)).set('Accept-Language', 'en').expect(200)).body);
  const audit = (action: string) => h.admin<Row>(`select context from audit_log where kind = 'business' and action = $1 order by id`, [action]);
  const refreshJobs = () => h.admin<Row>(`select state from pgboss.job where name = $1 and state in ('created', 'active')`, [REPORT_REFRESH_QUEUE]);

  async function head(name: string): Promise<{ person: string }> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1990-01-01','female') returning id`, [gz, hh!.id, name]);
    return { person: p!.id };
  }
  const log = (who: Session, person: string, type: string, money: { amount: string; currency: string }, eventDate: string) =>
    idem(inGz(h.post('/api/assistance-events', who, {
      personId: person, collectedByPersonId: person, programId, type, method: 'cash', money, fund: 'sadaqah', fundingSource: 'pool', eventDate,
    })));

  beforeAll(async () => {
    h = await startHarness();
    boss = createBoss(h.db.url);
    await startBoss(boss, h.db.url);
    worker = h.db.asRole('app_worker');
    gz = h.country('GZ');
    const d = await h.admin<{ today: string; prev: string }>(
      `select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as today,
              to_char(date_trunc('month', (now() at time zone 'Asia/Gaza')::date) - interval '1 month' + interval '14 days', 'YYYY-MM-DD') as prev`);
    today = d[0]!.today;
    prevMonthDay = d[0]!.prev;
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Journey program',true) returning id`, [`J-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    // ILS is priced long before the events; EGP has no rate yet, so an EGP event is saved pending a rate.
    await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ((${`'${today}'`}::date - 90), 'ILS', '0.25', 'manual', 'confirmed')`);
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await h?.stop();
  });

  it('runs from logged assistance to a frozen PDF, a rate change that moves the dashboard but not the export, and the lock', async () => {
    // 1. Assistance: a USD event this month, a pending-rate EGP event, and an ILS event last month that is then reversed
    const mum = await head('Journey Mum');
    const cur = await log(caseWorker, mum.person, 'food_parcel', { amount: '100.00', currency: 'USD' }, today).expect(201);
    expect(cur.body.usdAmount).toBe('100.00');
    const pending = await log(caseWorker, mum.person, 'rent', { amount: '500.00', currency: 'EGP' }, today).expect(201);
    expect(pending.body).toMatchObject({ flags: ['pending_rate'], usdAmount: null });
    const old = await log(caseWorker, mum.person, 'education', { amount: '400.00', currency: 'ILS' }, prevMonthDay).expect(201);
    expect(old.body.usdAmount).toBe('100.00');
    const req = await idem(inGz(h.post('/api/reversals', caseWorker, { target: 'event', targetId: old.body.id, reason: 'logged against the wrong family' }))).expect(201);
    await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, cm, { decision: 'approve' }))).expect(201);

    // 2. Closing a distribution marks the figures stale and queues a refresh, in the same transaction
    await h.admin(`delete from pgboss.job where name = $1`, [REPORT_REFRESH_QUEUE]);
    const location = (await inGz(h.post('/api/locations', cm, { name: 'Journey Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id as string;
    const dist = (await idem(inGz(h.post('/api/distributions', caseWorker, {
      programId, title: 'Journey distribution', status: 'scheduled', date: today, locationId: location, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
      currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
    }))).expect(201)).body as { id: string };
    await inGz(h.post(`/api/distributions/${dist.id}/close`, caseWorker, { reason: 'All stations finished' })).expect(200);
    expect((await h.admin<Row>(`select dirty_at from report_refresh_state`))[0]!.dirty_at).not.toBeNull();
    expect(await refreshJobs()).toHaveLength(1);

    // 3. The refresh job runs
    const r1 = await runReportRefresh(worker, boss, new Date());
    expect(r1).toMatchObject({ failed: 0 });
    const state = (await h.admin<Row>(`select dirty_at, last_finished_at, last_error from report_refresh_state`))[0]!;
    expect(state.last_finished_at).not.toBeNull();
    expect(state.last_error).toBeNull();

    // 4. The dashboard matches the seeded events: the reversal of last month's event is this month's, and that event stays last month's
    const screen = await dashboard();
    const a = screen.combined.figures.period.assistance;
    expect(a).toMatchObject({ events: 2, reversalEvents: 1, pendingRateEvents: 1, grossUsdMinor: '10000', reversedUsdMinor: '10000', netUsdMinor: '0' });
    expect(screen.countries[0]!.snapshotVersion).toBeTruthy();

    // 5. An export with the page's snapshot versions
    const body = {
      kind: 'dashboard', countryIds: [gz], period: { kind: 'month' }, sections: ['key_figures', 'assistance'], lang: 'en', displayTimeZone: 'Asia/Gaza',
      snapshotVersions: [{ countryId: gz, version: screen.countries[0]!.snapshotVersion }],
    };
    const exportId = (await idem(inGz(h.post('/api/reports/exports', cm, body))).expect(202)).body.id as string;
    const frozen = (await h.admin<Row>(`select report_data from report_exports where id = $1`, [exportId]))[0]!.report_data;
    expect(frozen.combined?.period?.assistance ?? frozen.figures?.period?.assistance ?? JSON.stringify(frozen)).toBeTruthy();
    expect(JSON.stringify(frozen)).toContain('"10000"');

    // 6. The PDF job renders the frozen data
    await runReportPdf({ db: worker, s3, render: renderPdf, now: () => new Date(), log: (l) => void logs.push(l) }, { data: { exportId }, retryCount: 0, retryLimit: 2 });
    const done = (await h.get(`/api/reports/exports/${exportId}`, cm).expect(200)).body;
    expect(done).toMatchObject({ id: exportId, status: 'done' });
    const key = `exports/${exportId}-1.pdf`;
    expect(s3.objects.get(key)!.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(logs.find((l) => l.event === 'reporting.pdf')).toMatchObject({ outcome: 'done' });
    expect(logs.some((l) => 'alert' in l)).toBe(false);

    // 7. A download URL is issued for exactly that file
    const dl = (await h.get(`/api/reports/exports/${exportId}/download`, cm).expect(200)).body as { url: string };
    expect(dl.url).toBeTruthy();
    expect(h.files.gets.at(-1)).toMatchObject({ key });

    // 8. Both steps are in the audit log, with no names
    const requested = (await audit('export_requested')).filter((r) => r.context?.exportId === exportId);
    const downloaded = (await audit('export_downloaded')).filter((r) => r.context?.exportId === exportId);
    expect(requested).toHaveLength(1);
    expect(downloaded).toHaveLength(1);
    expect(JSON.stringify([requested, downloaded])).not.toContain('Journey Mum');

    // 9. Finance confirms an EGP rate; the sweep marks the figures stale and queues a refresh; the dashboard moves, the export does not
    await h.admin(`delete from pgboss.job where name = $1`, [REPORT_REFRESH_QUEUE]);
    await inGz(h.post('/api/rates', finance, { rateDate: today, currency: 'EGP', usdPerUnit: '0.02', source: 'manual' })).expect(201);
    await inGz(h.post('/api/rates/confirm-day', finance, { date: today })).expect(201);
    expect(await runPendingRateSweep({ db: worker }, boss, { currency: 'EGP' })).toBe(1);
    expect((await h.admin<Row>(`select dirty_at from report_refresh_state`))[0]!.dirty_at).not.toBeNull();
    expect(await refreshJobs()).toHaveLength(1);
    await runReportRefresh(worker, boss, new Date());
    const after = (await dashboard()).combined.figures.period.assistance;
    expect(after).toMatchObject({ pendingRateEvents: 0, grossUsdMinor: '11000', reversedUsdMinor: '10000', netUsdMinor: '1000' }); // 500 EGP at 0.02 = 10.00 USD
    const still = (await h.admin<Row>(`select report_data from report_exports where id = $1`, [exportId]))[0]!.report_data;
    expect(still).toEqual(frozen);

    // 10. The country is locked: a new export and the earlier download are both 423
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      const refused = await idem(inGz(h.post('/api/reports/exports', cm, body))).expect(423);
      expect(refused.body).toMatchObject({ error: 'country_locked' });
      expect(refused.body.message).toBeTruthy();
      const blocked = await h.get(`/api/reports/exports/${exportId}/download`, cm).expect(423);
      expect(blocked.body).toMatchObject({ error: 'country_locked' });
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });
});

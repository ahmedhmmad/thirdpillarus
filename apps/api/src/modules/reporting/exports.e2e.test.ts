import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { DashboardResponseSchema, ExportSchema, REPORT_PDF_QUEUE, REPORT_PDF_QUEUE_OPTIONS, todayIn } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { createBoss } from '../../../../worker/src/boss';
import { ensurePdfQueue } from './pdf-queue';
import { DB_TOKEN } from '../../platform/db';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('exports', () => {
  let h: H;
  let eg: string;
  let gz: string;
  let egManager: Session;
  let egManagerId: string;
  let viewOnly: Session;
  let finance: Session;
  let caseWorker: Session;
  let sysAdmin: Session;
  const seeded: string[] = [];
  let seq = 0;

  const key = () => randomUUID();
  const dashBody = (countryIds: string[], over: Row = {}) => ({
    kind: 'dashboard', countryIds, period: { kind: 'month' }, sections: ['key_figures', 'assistance'], lang: 'en', displayTimeZone: 'Africa/Cairo', ...over,
  });
  const create = (s: Session, body: Row, country = eg, idem = key()) =>
    h.post('/api/reports/exports', s, body).set('x-country-id', country).set('Idempotency-Key', idem);
  const refresh = (country: string) =>
    h.admin(`select app.report_refresh($1, (now() at time zone (select time_zone from countries where id = $1))::date)`, [country]);
  const row = async (id: string) => (await h.admin<Row>(`select * from report_exports where id = $1`, [id]))[0]!;
  const audit = (action: string) => h.admin<Row>(`select * from audit_log where kind = 'business' and action = $1 order by id`, [action]);
  const finish = async (id: string, over = `expires_at = now() + interval '7 days'`) => {
    await h.admin(`update report_exports set status = 'running', attempt_count = 1 where id = $1`, [id]);
    await h.admin(`update report_exports set status = 'done', s3_key = 'exports/test.pdf', size_bytes = 10, finished_at = now(), ${over} where id = $1`, [id]);
  };

  async function asUser(userId: string, text: string, params: unknown[]): Promise<void> {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false)`, [userId]);
      await c.query(text, params);
    } finally {
      await c.end();
    }
  }

  async function seedEvent(country: string, by: string, name: string, usdMinor = 10000) {
    seq += 1;
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1, $1, $1) returning id`, [`XPRG-${name}-${seq}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, country]);
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]);
    const [pe] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [country, hh!.id, name]);
    await asUser(by,
      `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source,
         event_date, usd_per_unit, usd_amount_minor)
       values ($1,$2,$3,$3,$4,'food_parcel','cash',$5,'USD','sadaqah','pool',(now() at time zone (select time_zone from countries where id = $1))::date,1,$5)`,
      [country, hh!.id, pe!.id, p!.id, usdMinor]);
    seeded.push(by, hh!.id, pe!.id);
    return { householdId: hh!.id, personId: pe!.id };
  }

  /** A done export row written directly (the 24 h count and the limit read these). */
  const insertDone = (userId: string, n: number) => h.admin(
    `insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, status, file_name, data_as_of, schema_version, requested_by, report_data)
     select 'dashboard', array[$1]::uuid[], array['export'], '{}'::jsonb, 'en', 'UTC', 'running', 'x.pdf', now(), 1, $2, '{}'::jsonb from generate_series(1, $3)`,
    [eg, userId, n]).then(() => h.admin(`update report_exports set status = 'done' where requested_by = $1`, [userId]));

  beforeAll(async () => {
    h = await startHarness();
    eg = h.country('EG');
    gz = h.country('GZ');
    const m = await h.newUser([[eg, 'country_manager']]);
    egManagerId = m.id;
    egManager = await h.login(m);
    viewOnly = await h.login(await h.newUser([[eg, 'view_only']]));
    finance = await h.login(await h.newUser([[eg, 'finance']]));
    caseWorker = await h.login(await h.newUser([[eg, 'case_worker']]));
    sysAdmin = await h.login(await h.newUser([[eg, 'system_admin']]));
    await seedEvent(eg, egManagerId, 'Layla Seed');
    await refresh(eg);
  });
  // each test starts with nothing queued or running, so the limit of three cannot leak between tests
  beforeEach(async () => { await h.admin(`update report_exports set status = 'failed' where status in ('queued', 'running')`); });
  afterAll(() => h?.stop());

  it('the temporary stubs are gone and every export route is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    expect(routes.filter((r) => r.controller === 'ReportingStubsController')).toEqual([]);
    for (const p of ['api/reports/exports', 'api/reports/exports/:id', 'api/reports/exports/:id/download']) expect(routes.some((r) => r.path === p), p).toBe(true);
  });

  it('a Country Manager exports Egypt: 202, one reporting.pdf job stored as job_id, one audit entry with no names', async () => {
    const res = await create(egManager, dashBody([eg])).expect(202);
    const id = res.body.id as string;
    const x = await row(id);
    expect(x).toMatchObject({ kind: 'dashboard', status: 'queued', lang: 'en', display_time_zone: 'Africa/Cairo', schema_version: 1, calc_version: 1 });
    expect(x.required_any).toEqual(['export']);
    expect(x.file_name).toMatch(/^Third-Pillar-metrics-.+\.pdf$/);
    expect(x.job_id).toBeTruthy();
    const jobs = await h.admin<Row>(`select id, data from pgboss.job where name = 'reporting.pdf' and data ->> 'exportId' = $1`, [id]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(x.job_id);
    const a = (await audit('export_requested')).filter((r) => r.context?.exportId === id);
    expect(a).toHaveLength(1);
    expect(a[0]!.context).toMatchObject({ kind: 'dashboard', countryIds: [eg], calcVersion: 1, sections: ['key_figures', 'assistance'] });
    const text = JSON.stringify(a[0]!.context);
    for (const n of ['Layla', 'Egypt', 'User ']) expect(text).not.toContain(n);
    // the status route shows it
    const st = ExportSchema.parse((await h.get(`/api/reports/exports/${id}`, egManager).expect(200)).body);
    expect(st).toMatchObject({ id, kind: 'dashboard', status: 'queued' });
    expect(Object.keys((await h.get(`/api/reports/exports/${id}`, egManager)).body)).not.toContain('reportData');
  });

  it('the same Idempotency-Key returns the same id and no second job; other sections under it are 422', async () => {
    const idem = key();
    const a = await create(egManager, dashBody([eg]), eg, idem).expect(202);
    const b = await create(egManager, dashBody([eg]), eg, idem).expect(202);
    expect(b.body.id).toBe(a.body.id);
    expect(await h.admin(`select 1 from pgboss.job where name = 'reporting.pdf' and data ->> 'exportId' = $1`, [a.body.id])).toHaveLength(1);
    await create(egManager, dashBody([eg], { sections: ['applications'] }), eg, idem).expect(422);
  });

  it('frozen = on screen: after a refresh changes the figures, the export holds the figures the page showed', async () => {
    const screen = DashboardResponseSchema.parse((await h.get(`/api/dashboard?countryIds=${eg}&period=month`, egManager).set('x-country-id', eg).expect(200)).body);
    const events = screen.combined.figures.period.assistance.events;
    await seedEvent(eg, egManagerId, 'Huda Seed');
    await refresh(eg);
    const fresh = DashboardResponseSchema.parse((await h.get(`/api/dashboard?countryIds=${eg}&period=month`, egManager).set('x-country-id', eg).expect(200)).body);
    expect(fresh.combined.figures.period.assistance.events).toBe(events + 1);

    const res = await create(egManager, dashBody([eg], { snapshotVersions: [{ countryId: eg, version: screen.countries[0]!.snapshotVersion }] })).expect(202);
    const data = (await row(res.body.id)).report_data;
    expect(data.combined).toEqual(screen.combined.figures);
    expect(data.combined.period.assistance.events).toBe(events);
    expect(data.countries[0].figures).toEqual(screen.countries[0]!.figures);
    // without versions the latest snapshot is frozen
    const latest = await create(egManager, dashBody([eg])).expect(202);
    expect((await row(latest.body.id)).report_data.combined).toEqual(fresh.combined.figures);
  });

  it('a version that is no longer kept is 409 snapshot_stale', async () => {
    const [snap] = await h.admin<{ version: string }>(`select version::text from report_snapshots_latest where country_id = $1 and period_kind = 'month'`, [eg]);
    await refresh(eg);
    await h.admin(`update report_snapshots set as_of = now() - interval '25 hours' where country_id = $1 and period_kind = 'month' and version = $2`, [eg, snap!.version]);
    await h.admin(`select app.report_prune()`);
    const res = await create(egManager, dashBody([eg], { snapshotVersions: [{ countryId: eg, version: snap!.version }] })).expect(409);
    expect(res.body.error).toBe('snapshot_stale');
    await create(egManager, dashBody([eg], { snapshotVersions: [{ countryId: eg, version: 'abc' }] })).expect(409);
  });

  it('a custom period freezes the figures at request; later changes do not move report_data', async () => {
    const to = todayIn('Africa/Cairo', new Date());
    const from = new Date(Date.parse(`${to}T00:00:00Z`) - 5 * 86_400_000).toISOString().slice(0, 10);
    const res = await create(egManager, dashBody([eg], { period: { kind: 'custom', from, to } })).expect(202);
    const before = await row(res.body.id);
    expect(before.resolved_periods).toEqual([{ countryId: eg, from, to }]);
    expect(before.file_name).toContain(`${from}-to-${to}`);
    const n = before.report_data.combined.period.assistance.events;
    expect(n).toBeGreaterThanOrEqual(1);
    await seedEvent(eg, egManagerId, 'Late Seed');
    expect((await row(res.body.id)).report_data).toEqual(before.report_data);
    const again = await create(egManager, dashBody([eg], { period: { kind: 'custom', from, to } })).expect(202);
    expect((await row(again.body.id)).report_data.combined.period.assistance.events).toBe(n + 1);
    // a custom end in the future is refused
    const future = new Date(Date.parse(`${to}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    const bad = await create(egManager, dashBody([eg], { period: { kind: 'custom', from, to: future } })).expect(422);
    expect(bad.body.error).toBe('period_invalid');
  });

  it('report_data of a dashboard export holds no distinct key and no seeded id', async () => {
    const res = await create(egManager, dashBody([eg])).expect(202);
    const text = JSON.stringify((await row(res.body.id)).report_data);
    expect(text).not.toContain('distinct');
    expect(text).not.toContain('staffIds');
    for (const id of seeded) expect(text).not.toContain(id);
  });

  it('displayTimeZone: Asia/Calcutta is accepted, Mars/Base is 422 time_zone_invalid', async () => {
    await create(egManager, dashBody([eg], { displayTimeZone: 'Asia/Calcutta' })).expect(202);
    const res = await create(egManager, dashBody([eg], { displayTimeZone: 'Mars/Base' })).expect(422);
    expect(res.body).toMatchObject({ error: 'time_zone_invalid' });
  });

  it('Egypt + Gaza without Gaza is 403 naming Gaza and export', async () => {
    const res = await create(egManager, dashBody([eg, gz])).expect(403);
    expect(res.body).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'export', countryName: 'Gaza' } });
    expect(res.body.message).toBeTruthy();
  });

  it('View Only (no export) gets 403', async () => {
    await create(viewOnly, dashBody([eg])).expect(403);
  });

  it('a locked Egypt is 423 country_locked, for a System Admin too', async () => {
    await h.admin(`update countries set locked_at = now() where id = $1`, [eg]);
    try {
      const res = await create(sysAdmin, dashBody([eg])).expect(423);
      expect(res.body).toMatchObject({ error: 'country_locked', params: { countryName: 'Egypt' } });
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [eg]);
    }
  });

  it('a non-admin Country Manager of a locked Egypt is 423 country_locked (en and ar), not "no role"; no role is still country_not_allowed', async () => {
    const wbOnly = await h.login(await h.newUser([[h.country('WB'), 'country_manager']]));
    const second = await h.login(await h.newUser([[eg, 'country_manager'], [gz, 'country_manager']])); // keeps a session while Egypt is locked
    await h.admin(`update countries set locked_at = now() where id = $1`, [eg]);
    try {
      const res = await create(second, dashBody([eg])).expect(423);
      expect(res.body).toMatchObject({ error: 'country_locked', params: { countryName: 'Egypt' } });
      expect(res.body.message).toContain('unlock');
      const ar = await h.post('/api/reports/exports', second, dashBody([eg])).set('x-country-id', eg).set('Idempotency-Key', key()).set('Accept-Language', 'ar').expect(423);
      expect(ar.body.params.countryName).not.toBe('Egypt');
      // a user with no role in Egypt is told they have no access, not that it is locked
      expect((await create(wbOnly, dashBody([eg])).expect(403)).body.error).toBe('country_not_allowed');
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [eg]);
    }
  });

  it('an empty sections list is 422 sections_required', async () => {
    const res = await create(egManager, dashBody([eg], { sections: [] })).expect(422);
    expect(res.body).toMatchObject({ error: 'sections_required' });
  });

  it('a fourth export while 3 are queued is 429 export_limit; another user is not affected', async () => {
    const u = await h.newUser([[eg, 'country_manager']]);
    const s = await h.login(u);
    for (let i = 0; i < 3; i++) await create(s, dashBody([eg])).expect(202);
    const res = await create(s, dashBody([eg])).expect(429);
    expect(res.body).toMatchObject({ error: 'export_limit', params: { max: 3 } });
    await create(egManager, dashBody([eg])).expect(202);
  });

  it('another user\'s export is 404 export_not_found on status, download and list', async () => {
    const mine = (await create(egManager, dashBody([eg])).expect(202)).body.id as string;
    const other = await h.login(await h.newUser([[eg, 'country_manager']]));
    expect((await h.get(`/api/reports/exports/${mine}`, other).expect(404)).body.error).toBe('export_not_found');
    expect((await h.get(`/api/reports/exports/${mine}/download`, other).expect(404)).body.error).toBe('export_not_found');
    const list = (await h.get('/api/reports/exports', other).expect(200)).body as Row[];
    expect(list.some((e) => e.id === mine)).toBe(false);
    const own = (await h.get('/api/reports/exports', egManager).expect(200)).body as Row[];
    expect(own.length).toBeLessThanOrEqual(10);
    expect(own.some((e) => e.id === mine)).toBe(true);
  });

  describe('download', () => {
    it('while queued: 409 export_not_ready with the status', async () => {
      const id = (await create(egManager, dashBody([eg])).expect(202)).body.id as string;
      const res = await h.get(`/api/reports/exports/${id}/download`, egManager).expect(409);
      expect(res.body).toMatchObject({ error: 'export_not_ready', params: { status: 'queued' } });
    });

    it('a done export returns a link and writes export_downloaded', async () => {
      const u = await h.newUser([[eg, 'country_manager']]);
      const s = await h.login(u);
      const id = (await create(s, dashBody([eg])).expect(202)).body.id as string;
      await finish(id);
      const res = await h.get(`/api/reports/exports/${id}/download`, s).expect(200);
      expect(res.body.url).toContain('exports%2Ftest.pdf');
      expect(h.files.gets.at(-1)).toMatchObject({ key: 'exports/test.pdf', filename: (await row(id)).file_name });
      const a = (await audit('export_downloaded')).filter((r) => r.context?.exportId === id);
      expect(a).toHaveLength(1);
      expect(JSON.stringify(a[0]!.context)).not.toContain('User ');
    });

    it('after the country was locked: 423; after the user lost export: 403 permission_revoked', async () => {
      const u = await h.newUser([[eg, 'country_manager']]);
      const s = await h.login(u);
      const id = (await create(s, dashBody([eg])).expect(202)).body.id as string;
      await finish(id);
      await h.admin(`update countries set locked_at = now() where id = $1`, [eg]);
      try {
        const res = await h.get(`/api/reports/exports/${id}/download`, s).expect(423);
        expect(res.body).toMatchObject({ error: 'country_locked', params: { countryName: 'Egypt' } });
      } finally {
        await h.admin(`update countries set locked_at = null where id = $1`, [eg]);
      }
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'export','revoke')`, [u.id, eg]);
      const res = await h.get(`/api/reports/exports/${id}/download`, s).expect(403);
      expect(res.body).toMatchObject({ error: 'permission_revoked', params: { countryName: 'Egypt' } });
    });

    it('past expires_at: 410 export_expired', async () => {
      const id = (await create(egManager, dashBody([eg])).expect(202)).body.id as string;
      await finish(id, `expires_at = now() - interval '1 minute'`);
      const res = await h.get(`/api/reports/exports/${id}/download`, egManager).expect(410);
      expect(res.body).toMatchObject({ error: 'export_expired', params: { days: 7 } });
    });
  });

  describe('threshold alert', () => {
    const alerts = (userId: string) => h.admin<Row>(`select user_id, payload from staff_notifications where kind = 'export_threshold' and payload ->> 'userId' = $1`, [userId]);
    const emails = () => h.admin<Row>(`select recipient_user_id, vars from outbox_messages where template = 'export_threshold'`);
    const activeAdmins = async () => (await h.admin<{ n: string }>(
      `select count(distinct r.user_id)::text as n from user_country_roles r join users u on u.id = r.user_id and u.deactivated_at is null where r.role = 'system_admin'`))[0]!.n;

    it('the 21st export in 24 h alerts every active System Admin once; the 22nd does not; concurrent requests alert once', async () => {
      const dead = await h.newUser([[eg, 'system_admin']]);
      await h.admin(`update users set deactivated_at = now() where id = $1`, [dead.id]);
      const admins = Number(await activeAdmins());
      expect(admins).toBeGreaterThanOrEqual(1);

      const u = await h.newUser([[eg, 'country_manager']]);
      const s = await h.login(u);
      await insertDone(u.id, 19);
      await create(s, dashBody([eg])).expect(202); // the 20th
      expect(await alerts(u.id)).toHaveLength(0);
      const emailsBefore = (await emails()).length;
      await create(s, dashBody([eg])).expect(202); // the 21st
      const got = await alerts(u.id);
      expect(got).toHaveLength(admins);
      expect(got[0]!.payload).toEqual({ userId: u.id, count: 21 });
      expect(got.map((g) => g.user_id)).not.toContain(dead.id);
      const mails = await emails();
      expect(mails.length - emailsBefore).toBe(admins);
      const actorName = (await h.admin<{ name_en: string }>(`select name_en from users where id = $1`, [u.id]))[0]!.name_en;
      expect(mails.slice(-admins).map((m) => m.vars.actorName)).toEqual(Array(admins).fill(actorName)); // the email names who exported
      // the System Admin's bell: the display name, never the id
      const bell = (await h.get('/api/notifications', sysAdmin).expect(200)).body.items.find((n: Row) => n.kind === 'export_threshold');
      expect(bell.payload).toEqual({ count: 21, actorName });
      expect(JSON.stringify(bell)).not.toContain(u.id);
      await create(s, dashBody([eg])).expect(202); // the 22nd
      expect(await alerts(u.id)).toHaveLength(admins);

      // concurrent: 18 already made, six sent at once; the limit lets three through (19th, 20th, 21st), one alert set
      const c = await h.newUser([[eg, 'country_manager']]);
      const cs = await h.login(c);
      await insertDone(c.id, 18);
      const all = await Promise.all(Array.from({ length: 6 }, () => create(cs, dashBody([eg]))));
      expect(all.filter((r) => r.status === 202)).toHaveLength(3);
      expect(all.filter((r) => r.status === 429)).toHaveLength(3);
      expect(await alerts(c.id)).toHaveLength(admins);
    });
  });

  describe('statement', () => {
    it('Finance exports a statement for a person in their country: 202, personId in the audit entry; a Case Worker gets 403', async () => {
      const { householdId, personId } = await seedEvent(eg, egManagerId, 'Statement Seed');
      await h.admin(`update households set ref_code = 'EG-STM-1' where id = $1`, [householdId]);
      const body = { kind: 'statement', personId, lang: 'en', displayTimeZone: 'Africa/Cairo' };
      const res = await create(finance, body).expect(202);
      const x = await row(res.body.id);
      expect(x).toMatchObject({ kind: 'statement', status: 'queued', file_name: 'statement-EG-STM-1.pdf' });
      expect(x.required_any).toEqual(['ledger_record_spend', 'ledger_payout_revoke']);
      expect(x.country_ids).toEqual([eg]);
      expect(x.report_data).toMatchObject({ kind: 'statement', familyRef: 'EG-STM-1', personName: 'Statement Seed' });
      expect(x.report_data.columns).toHaveLength(10);
      const a = (await audit('export_requested')).filter((r) => r.context?.exportId === res.body.id);
      expect(a[0]!.context).toMatchObject({ kind: 'statement', personId });
      expect(JSON.stringify(a[0]!.context)).not.toContain('Statement Seed');
      await create(caseWorker, body).expect(403);
      // a Country Manager has export but no ledger permission: a statement still needs one
      const m = await create(egManager, body).expect(403);
      expect(m.body.error).toBe('permission_needed');
      // a person of another country is not found
      await create(finance, { ...body, personId: randomUUID() }).expect(404);
    });
  });
});


describe('exports around the pdf queue', () => {
  it('a request before the queue exists is 503 pdf_unavailable, not a 500; the bootstrap creates it again, idempotently', async () => {
    const h = await startHarness();
    try {
      const eg = h.country('EG');
      const s = await h.login(await h.newUser([[eg, 'country_manager']]));
      const body = { kind: 'dashboard', countryIds: [eg], period: { kind: 'month' }, sections: ['key_figures'], lang: 'en', displayTimeZone: 'UTC' };
      const send = () => h.post('/api/reports/exports', s, body).set('x-country-id', eg).set('Idempotency-Key', randomUUID());
      const owner = createBoss(h.db.url);
      await owner.start();
      try {
        await owner.deleteQueue(REPORT_PDF_QUEUE);
        const res = await send().expect(503);
        expect(res.body).toMatchObject({ error: 'pdf_unavailable' });
        expect(await h.admin(`select 1 from report_exports`)).toHaveLength(0); // the whole request rolled back
        // the API's own bootstrap must never poison its pool, whether or not its role may create the queue (twice: idempotent)
        const apiDb = h.app.get(DB_TOKEN);
        const made = await ensurePdfQueue(apiDb);
        expect(await ensurePdfQueue(apiDb)).toBe(made);
        if (!made) await owner.createQueue(REPORT_PDF_QUEUE, { ...REPORT_PDF_QUEUE_OPTIONS });
        expect(await h.admin(`select 1 from pgboss.queue where name = $1`, [REPORT_PDF_QUEUE])).toHaveLength(1);
        await send().expect(202);
      } finally {
        await owner.stop({ graceful: false });
      }
    } finally {
      await h.stop();
    }
  });
});

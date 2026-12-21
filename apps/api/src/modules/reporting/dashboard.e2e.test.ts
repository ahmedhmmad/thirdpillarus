import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { DashboardResponseSchema, InsightsDashboardSchema, RecentSchema } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { randomUUID } from 'node:crypto';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { DashboardService } from './dashboard.service';
import { ReportingError } from './reporting.errors';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('dashboard reads', () => {
  let h: H;
  let eg: string;
  let gz: string;
  let wb: string;
  let egManager: Session;
  let bothManager: Session;
  let bothManagerId: string;
  let viewOnly: Session;
  let finance: Session;
  const seededIds: string[] = [];
  const dash = (s: Session, qs: string, country = eg) => h.get(`/api/dashboard?${qs}`, s).set('x-country-id', country);
  const recent = (s: Session, qs: string, country = eg) => h.get(`/api/dashboard/recent?${qs}`, s).set('x-country-id', country);
  const refresh = async (country: string) => {
    await h.admin(`select app.report_refresh($1, (now() at time zone (select time_zone from countries where id = $1))::date)`, [country]);
  };

  /** Runs one statement with app.user_id set: an assistance event takes its logger from the session. */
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

  /** One household with a head, and one assistance event logged by `by` today in the country. */
  async function seedEvent(country: string, by: string, name: string, usdMinor = 10000) {
    const [p] = await h.admin<{ id: string }>(
      `insert into programs (code, name_ar, name_en) values ($1, $1, $1) returning id`, [`PRG-${name}-${seededIds.length}`]);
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
    seededIds.push(by, hh!.id, pe!.id); // not the program: byProgram.programId is part of the response contract
  }

  beforeAll(async () => {
    h = await startHarness();
    eg = h.country('EG');
    gz = h.country('GZ');
    wb = h.country('WB');
    egManager = await h.login(await h.newUser([[eg, 'country_manager']]));
    const both = await h.newUser([[eg, 'country_manager'], [gz, 'country_manager']]);
    bothManagerId = both.id;
    bothManager = await h.login(both);
    viewOnly = await h.login(await h.newUser([[eg, 'view_only']]));
    finance = await h.login(await h.newUser([[eg, 'finance']]));
    // the same staff member logs in both countries
    await seedEvent(eg, bothManagerId, 'Layla Seed');
    await seedEvent(gz, bothManagerId, 'Huda Seed', 2500);
    await refresh(eg);
  });
  afterAll(() => h?.stop());

  it('both routes are declared with a permission, and every route is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    const find = (path: string) => routes.find((r) => r.path === path);
    expect(find('api/dashboard')).toMatchObject({ hasPermission: true, handler: 'dashboard' });
    expect(find('api/dashboard/recent')).toMatchObject({ hasPermission: true });
    expect(routes.filter((r) => r.controller === 'ReportingStubsController' && r.path.startsWith('api/dashboard'))).toEqual([]);
  });

  it('a country the user holds no dashboard permission in is 403 naming that country', async () => {
    const res = await dash(egManager, `countryIds=${eg}&countryIds=${gz}&period=month`).expect(403);
    expect(res.body).toMatchObject({ params: { needsPermission: 'dashboard', countryName: 'Gaza' } });
    expect(res.body.error).toBeTruthy();
    expect(res.body.message).toBeTruthy();
    // the same via a comma-separated list
    const res2 = await dash(egManager, `countryIds=${eg},${gz}&period=month`).expect(403);
    expect(res2.body.params.countryName).toBe('Gaza');
  });

  it('Egypt alone with month returns the latest snapshot: its asOf and version', async () => {
    const [snap] = await h.admin<{ version: string; as_of: Date }>(
      `select version::text, as_of from report_snapshots_latest where country_id = $1 and period_kind = 'month'`, [eg]);
    const res = await dash(egManager, `countryIds=${eg}&period=month`).expect(200);
    const body = DashboardResponseSchema.parse(res.body);
    expect(body.countries).toHaveLength(1);
    expect(body.countries[0]).toMatchObject({ countryId: eg, code: 'EG', name: 'Egypt', currency: 'EGP', timeZone: 'Africa/Cairo', snapshotVersion: snap!.version });
    expect(new Date(body.countries[0]!.asOf).getTime()).toBe(snap!.as_of.getTime());
    expect(new Date(body.combined.asOf).getTime()).toBe(snap!.as_of.getTime());
    expect(body.countries[0]!.figures.period.assistance.events).toBe(1);
    expect(body.stale).toBe(false);
  });

  it('Egypt and Gaza for a user with both: one staff member counts once, and no id is in the body', async () => {
    await refresh(gz);
    const res = await dash(bothManager, `countryIds=${eg}&countryIds=${gz}&period=month`).expect(200);
    const body = DashboardResponseSchema.parse(res.body);
    expect(body.countries).toHaveLength(2);
    expect(body.combined.figures.period.assistance.staff).toBe(1);
    expect(body.combined.figures.period.assistance.events).toBe(2);
    expect(body.combined.figures.period.assistance.netUsdMinor).toBe('12500');
    const [c0, c1] = body.countries;
    expect(body.combined.sameRange).toBe(c0!.from === c1!.from && c0!.to === c1!.to); // the zones differ only around midnight
    for (const id of seededIds) expect(res.text).not.toContain(id);
    expect(res.text).not.toContain('distinct');
    expect(res.text).not.toContain('staffIds');
  });

  it('a country with no snapshot is computed live, with asOf now and no version', async () => {
    await h.admin(`delete from report_snapshots where country_id = $1`, [gz]);
    const before = Date.now();
    const res = await dash(bothManager, `countryIds=${eg}&countryIds=${gz}&period=month`).expect(200);
    const body = DashboardResponseSchema.parse(res.body);
    const g = body.countries.find((c) => c.countryId === gz)!;
    expect(g.snapshotVersion).toBeNull();
    expect(new Date(g.asOf).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(g.figures.period.assistance.events).toBe(1);
    expect(body.combined.figures.period.assistance.staff).toBe(1);
    // asOf of the combined view is the oldest (the Egypt snapshot)
    expect(new Date(body.combined.asOf).getTime()).toBeLessThanOrEqual(new Date(g.asOf).getTime());
    await refresh(gz);
  });

  it('custom needs at most 366 days and not a future end: 422 period_invalid', async () => {
    const res = await dash(egManager, `countryIds=${eg}&period=custom&from=2025-01-01&to=2026-02-05`).expect(422);
    expect(res.body).toMatchObject({ error: 'period_invalid', params: { maxDays: 366 } });
    await dash(egManager, `countryIds=${eg}&period=custom&from=2026-02-05&to=2026-01-01`).expect(422);
    const future = await dash(egManager, `countryIds=${eg}&period=custom&from=2026-01-01&to=2999-01-01`).expect(422);
    expect(future.body.error).toBe('period_invalid');
  });

  it('a valid custom range is computed live for every country', async () => {
    const res = await dash(bothManager, `countryIds=${eg}&countryIds=${gz}&period=custom&from=2020-01-01&to=2020-02-01`).expect(200);
    const body = DashboardResponseSchema.parse(res.body);
    expect(body.countries.every((c) => c.snapshotVersion === null && c.from === '2020-01-01' && c.to === '2020-02-01')).toBe(true);
    expect(body.combined.sameRange).toBe(true);
    expect(body.combined.figures.period.assistance.events).toBe(0);
    expect(body.stale).toBe(false);
  });

  it('duplicate countryIds are 422 countries_duplicate', async () => {
    const res = await dash(egManager, `countryIds=${eg}&countryIds=${eg}&period=month`).expect(422);
    expect(res.body.error).toBe('countries_duplicate');
  });

  it('a snapshot older than 45 minutes makes the answer stale', async () => {
    await refresh(eg);
    await h.admin(`update report_snapshots set as_of = now() - interval '50 minutes' where country_id = $1`, [eg]);
    const res = await dash(egManager, `countryIds=${eg}&period=month`).expect(200);
    expect(res.body.stale).toBe(true);
    await h.admin(`update report_snapshots set as_of = now() - interval '30 minutes' where country_id = $1`, [eg]);
    expect((await dash(egManager, `countryIds=${eg}&period=month`).expect(200)).body.stale).toBe(false);
    await refresh(eg);
  });

  it('a country outside the session is refused too (403 naming it)', async () => {
    const res = await dash(egManager, `countryIds=${wb}&period=month`).expect(403);
    expect(res.body.params).toMatchObject({ needsPermission: 'dashboard', countryName: 'West Bank' });
  });

  describe('recent rows', () => {
    beforeAll(async () => {
      const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, case_worker_id) values ($1,'pending_review','staff','ar',$2) returning id`, [eg, bothManagerId]);
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Applicant Head')`, [eg, hh!.id]);
      await h.admin(`insert into review_items (country_id, kind, household_id, created_at) values ($1,'application',$2, now() - interval '9 days')`, [eg, hh!.id]);
    });

    it('a Country Manager gets both lists, shaped by RecentSchema', async () => {
      const res = await recent(egManager, `countryIds=${eg}`).expect(200);
      const body = RecentSchema.parse(res.body);
      expect(body.events).toHaveLength(1);
      expect(body.events![0]).toMatchObject({ name: 'Layla Seed', countryCode: 'EG', amount: { amount: '100.00', currency: 'USD' }, usd: '100.00' });
      expect(body.pendingApplications).toHaveLength(1);
      expect(body.pendingApplications![0]).toMatchObject({ name: 'Applicant Head', source: 'staff', people: 1, waitingDays: 9 });
    });

    it('View Only (dashboard, records) gets events and no pendingApplications', async () => {
      const res = await recent(viewOnly, `countryIds=${eg}`).expect(200);
      expect(res.body.events).toHaveLength(1);
      expect(res.body.pendingApplications).toBeUndefined();
    });

    it('Finance (dashboard only) is 403 on /recent', async () => {
      const res = await recent(finance, `countryIds=${eg}`).expect(403);
      expect(res.body.error).toBeTruthy();
      expect(JSON.stringify(res.body)).toContain('records');
    });

    it('duplicate countryIds are 422 countries_duplicate', async () => {
      expect((await recent(egManager, `countryIds=${eg}&countryIds=${eg}`).expect(422)).body.error).toBe('countries_duplicate');
    });

    it('Gaza and Egypt together: the last 10 events across both countries', async () => {
      const res = await recent(bothManager, `countryIds=${eg}&countryIds=${gz}`).expect(200);
      expect(res.body.events.map((e: { countryCode: string }) => e.countryCode).sort()).toEqual(['EG', 'GZ']);
    });
  });

  describe('permissions across countries, locks and the database check', () => {
    it('/recent leaves out a country where neither permission is held, and keeps the call', async () => {
      const u = await h.login(await h.newUser([[eg, 'view_only'], [gz, 'finance']]));
      const res = await recent(u, `countryIds=${eg},${gz}`, eg).expect(200);
      expect(res.body.events.map((e: { countryCode: string }) => e.countryCode)).toEqual(['EG']);
      expect(JSON.stringify(res.body)).not.toContain('Huda Seed');
      expect(res.body.pendingApplications).toBeUndefined();
    });

    it('/recent with neither permission in any chosen country is 403 naming the first one and both permissions', async () => {
      const u = await h.login(await h.newUser([[eg, 'view_only'], [gz, 'finance']]));
      const res = await recent(u, `countryIds=${gz}`, eg).expect(403);
      expect(res.body).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'records, approve_applications', countryName: 'Gaza' } });
    });

    it('header country A, countryIds [B], dashboard missing in B: 403 naming B', async () => {
      const res = await dash(egManager, `countryIds=${gz}&period=month`, eg).expect(403);
      expect(res.body).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'dashboard', countryName: 'Gaza' } });
    });

    it('dashboard held in B but not in the header country A: the route guard refuses', async () => {
      const u = await h.login(await h.newUser([[eg, 'intake_only'], [gz, 'country_manager']]));
      const res = await dash(u, `countryIds=${gz}&period=month`, eg).expect(403);
      expect(res.body).toMatchObject({ error: 'permission_denied', missingPermission: 'dashboard' });
    });

    it('a locked country: 423 country_locked for a non-admin on both routes; a System Admin still reads it', async () => {
      const mgr = await h.newUser([[eg, 'country_manager'], [wb, 'country_manager']]);
      const admin = await h.newUser([[eg, 'system_admin']]);
      await h.admin(`update countries set locked_at = now() where id = $1`, [wb]);
      try {
        const m = await h.login(mgr);
        const a = await h.login(admin);
        const d = await dash(m, `countryIds=${wb}&period=month`, eg).expect(423);
        expect(d.body).toMatchObject({ error: 'country_locked', params: { countryName: 'West Bank' } });
        const r = await recent(m, `countryIds=${wb}`, eg).expect(423);
        expect(r.body).toMatchObject({ error: 'country_locked', params: { countryName: 'West Bank' } });
        const ok = await dash(a, `countryIds=${eg}&countryIds=${wb}&period=month`, eg).expect(200);
        expect(ok.body.countries.map((c: { code: string }) => c.code).sort()).toEqual(['EG', 'WB']);
        await recent(a, `countryIds=${wb}`, eg).expect(200);
      } finally {
        await h.admin(`update countries set locked_at = null where id = $1`, [wb]);
      }
    });

    it('a country outside the session that is not locked stays permission_needed', async () => {
      const res = await dash(egManager, `countryIds=${wb}&period=month`, eg).expect(403);
      expect(res.body.error).toBe('permission_needed');
    });

    it('the database 42501 from report_figures_api is the same 403', async () => {
      // a service whose own check allows everything, so only the database check can refuse (intake only has no dashboard permission)
      const cw = await h.newUser([[eg, 'intake_only']]);
      const svc = await h.app.resolve(DashboardService);
      (svc as unknown as { perms: { can: () => Promise<boolean> } }).perms = { can: () => Promise.resolve(true) };
      const err = await svc.dashboard({ userId: cw.id, countryIds: [eg], requestId: randomUUID() }, { countryIds: eg, period: 'custom', from: '2020-01-01', to: '2020-01-31' }, 'en').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReportingError);
      expect((err as ReportingError).getStatus()).toBe(403);
      expect((err as ReportingError).getResponse()).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'dashboard', countryName: 'Egypt' } });
    });
  });
  describe('messaging and public tiles', () => {
    const tiles = (s: Session, qs: string, country = eg) => h.get(`/api/dashboard/messaging?${qs}`, s).set('x-country-id', country);
    const month = new Date().toISOString().slice(0, 7) + '-01';
    let n = 0;
    /** A household with a head and a phone, and one household message in `status` created this month. */
    async function message(country: string, status: string): Promise<void> {
      const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
      const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Tile Head','1985-01-01','female') returning id`, [country, hh]))[0]!.id;
      const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97059881${String(++n).padStart(4, '0')}`]))[0]!.id;
      await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phone]);
      await h.admin(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
         values ($1,'whatsapp','household','application_received','{}'::jsonb,$2,'application_received',$3,'ar','phone',$4,$5,$6)`,
        [`tile:${randomUUID()}`, status, country, phone, hh, person]);
    }
    async function invitation(country: string, status: string): Promise<void> {
      const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97059882${String(++n).padStart(4, '0')}`]))[0]!.id;
      await h.admin(
        `insert into invitations (country_id, name, phone_number_id, language, token_hash, status, expires_at) values ($1,'Guest',$2,'ar', sha256(gen_random_uuid()::text::bytea), $3, now() + interval '7 days')`,
        [country, phone, status]);
    }
    async function publicApplication(country: string, source: string): Promise<void> {
      const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'pending_review',$2,'ar') returning id`, [country, source]))[0]!.id;
      await h.admin(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2)`, [country, hh]);
    }

    beforeAll(async () => {
      await h.admin(`delete from outbox_messages; delete from invitations; delete from messaging_budget_months`);
      // Egypt: 3 sent, 2 failed, 1 queued (counted in neither); 2 invitations, 1 submitted; 2 public applications waiting (one is staff-made)
      for (const st of ['sent', 'delivered', 'accepted', 'failed', 'undelivered', 'queued']) await message(eg, st);
      await invitation(eg, 'sent');
      await invitation(eg, 'submitted');
      await publicApplication(eg, 'public_link');
      await publicApplication(eg, 'invitation');
      await publicApplication(eg, 'staff');
      await h.admin(`insert into messaging_budget_months (country_id, month, spent_micros) values ($1,$2,2500000)`, [eg, month]);
      // Gaza: 1 sent, 1 invitation, nothing waiting
      await message(gz, 'read');
      await invitation(gz, 'sent');
    });

    it('shows this month\'s messages, spend, invitations and public applications for the chosen country', async () => {
      const res = await tiles(egManager, `countryIds=${eg}`).expect(200);
      expect(res.body.countries).toHaveLength(1);
      expect(res.body.countries[0]).toMatchObject({ code: 'EG', figures: { messagesSent: 3, messagesFailed: 2, spendUsd: 2.5, invitationsSent: 2, invitationsSubmitted: 1, publicApplicationsAwaiting: 2 } });
      expect(res.body.combined).toEqual(res.body.countries[0].figures);
      expect(res.body.month).toBe(month.slice(0, 7));
    });

    it('tiles respect country scope: a country the user holds no dashboard permission in is refused, and combined sums only the chosen ones', async () => {
      const refused = await tiles(egManager, `countryIds=${eg},${gz}`).expect(403);
      expect(refused.body).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'dashboard', countryName: 'Gaza' } });
      const both = await tiles(bothManager, `countryIds=${eg},${gz}`).expect(200);
      expect(both.body.countries.map((c: { code: string }) => c.code).sort()).toEqual(['EG', 'GZ']);
      expect(both.body.combined).toMatchObject({ messagesSent: 4, messagesFailed: 2, invitationsSent: 3, publicApplicationsAwaiting: 2 });
      const gzOnly = await tiles(bothManager, `countryIds=${gz}`, gz).expect(200);
      expect(gzOnly.body.combined).toMatchObject({ messagesSent: 1, messagesFailed: 0, spendUsd: 0, invitationsSent: 1, invitationsSubmitted: 0, publicApplicationsAwaiting: 0 });
      // a role without the dashboard permission cannot read them at all
      const noDash = await h.login(await h.newUser([[eg, 'intake_only']]));
      await tiles(noDash, `countryIds=${eg}`).expect(403);
      await tiles(egManager, `countryIds=${eg},${eg}`).expect(422);
    });
  });

  describe('tags, outside aid and same-home blocks', () => {
    const blocks = (s: Session, qs: string, country = eg) => h.get(`/api/dashboard/insights?${qs}`, s).set('x-country-id', country);
    async function household(country: string, people: number): Promise<{ hh: string; persons: string[] }> {
      const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
      const persons: string[] = [];
      for (let i = 0; i < people; i++) {
        persons.push((await h.admin<{ id: string }>(
          `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'Block Person','1990-01-01','female') returning id`,
          [country, hh, i === 0 ? 'head' : 'spouse']))[0]!.id);
      }
      return { hh, persons };
    }
    const tag = (person: string, country: string, key: string) =>
      h.admin(`insert into person_tags (person_id, country_id, tag_id) select $1, $2, id from tags where key = $3`, [person, country, key]);
    let egA: { hh: string; persons: string[] };
    let egB: { hh: string; persons: string[] };
    let gzA: { hh: string; persons: string[] };

    beforeAll(async () => {
      egA = await household(eg, 2);
      egB = await household(eg, 1);
      gzA = await household(gz, 1);
      await tag(egA.persons[0]!, eg, 'widow');
      await tag(egA.persons[1]!, eg, 'amputee'); // a medical tag: counted by name only
      await tag(egB.persons[0]!, eg, 'widow');
      await tag(gzA.persons[0]!, gz, 'widow');
      const aid = (hh: string, country: string, from: string, to: string | null) =>
        h.admin(`insert into outside_aid_entries (country_id, household_id, organisation, aid_type, from_date, to_date) values ($1,$2,'Org','food',$3,$4)`, [country, hh, from, to]);
      await aid(egA.hh, eg, '2020-01-01', null);
      await aid(egA.hh, eg, '2020-01-01', '2999-01-01');
      await aid(egB.hh, eg, '2020-01-01', '2020-06-01'); // ended: not counted
      await aid(gzA.hh, gz, '2020-01-01', null);
      const pair = (a: string, b: string, country: string, strength: string, status: string) => {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        return h.admin(
          `insert into home_match_reviews (country_id, household_a, household_b, strength, status, address_hash_a, address_hash_b, link_id) values ($1,$2,$3,$4,$5,'x','y',null)`,
          [country, lo, hi, strength, status]);
      };
      await pair(egA.hh, egB.hh, eg, 'high', 'open');
      const egC = await household(eg, 1);
      await pair(egA.hh, egC.hh, eg, 'medium', 'open');
      const egD = await household(eg, 1);
      await pair(egB.hh, egD.hh, eg, 'high', 'dismissed'); // closed: not counted
    });

    it('counts people per tag, running outside aid and open same-home pairs for the chosen country', async () => {
      const res = await blocks(egManager, `countryIds=${eg}`).expect(200);
      expect(InsightsDashboardSchema.safeParse(res.body).success).toBe(true);
      const f = res.body.countries[0].figures;
      expect(f.byTag).toEqual([{ key: 'widow', name: 'Widow', people: 2 }, { key: 'amputee', name: 'Amputee', people: 1 }]);
      expect(f.outsideAid).toMatchObject({ households: 1, entries: 2 });
      // last 12 months: only egA's entries run in it (egB's ended in 2020); all time: both, out of every registered household
      expect(f.outsideAid.year).toEqual({ households: 1, totalHouseholds: expect.any(Number), organisations: 1, people: 2, byType: [{ type: 'food', households: 1 }] });
      expect(f.outsideAid.all).toEqual({ households: 2, totalHouseholds: expect.any(Number), organisations: 1, people: 3, byType: [{ type: 'food', households: 2 }] });
      expect(f.outsideAid.year.totalHouseholds).toBeGreaterThanOrEqual(4);
      expect(f.outsideAid.all.totalHouseholds).toBeGreaterThanOrEqual(f.outsideAid.year.totalHouseholds);
      expect(JSON.stringify(f.outsideAid)).not.toMatch(/amount|usd|currency/i);
      expect(f.possibleSameHome).toEqual({ open: 2, high: 1 });
      expect(res.body.combined).toEqual(f);
      // only counts and tag names: no condition detail or medical answer can be in the body
      expect(JSON.stringify(res.body)).not.toMatch(/conditions|urgency|evacuat/i);
    });

    it('names tags in Arabic when asked, and sums only the chosen countries', async () => {
      const ar = await blocks(bothManager, `countryIds=${eg},${gz}`).set('accept-language', 'ar').expect(200);
      expect(ar.body.combined.byTag[0]).toEqual({ key: 'widow', name: 'أرملة', people: 3 });
      expect(ar.body.combined.outsideAid).toMatchObject({ households: 2, entries: 3 });
      // the same organisation named in two countries counts once in the combined figure; households and people add up
      expect(ar.body.combined.outsideAid.all).toMatchObject({ households: 3, organisations: 1, people: 4, byType: [{ type: 'food', households: 3 }] });
      expect(ar.body.combined.outsideAid.year.totalHouseholds).toBe(ar.body.countries.reduce((a: number, c: { figures: { outsideAid: { year: { totalHouseholds: number } } } }) => a + c.figures.outsideAid.year.totalHouseholds, 0));
      const gzOnly = await blocks(bothManager, `countryIds=${gz}`, gz).expect(200);
      expect(gzOnly.body.combined).toMatchObject({ byTag: [{ key: 'widow', name: 'Widow', people: 1 }], outsideAid: { households: 1, entries: 1 }, possibleSameHome: { open: 0, high: 0 } });
      expect(gzOnly.body.combined.outsideAid.year).toMatchObject({ households: 1, organisations: 1, people: 1 });
    });

    it('follows the dashboard permission and country scope', async () => {
      const refused = await blocks(egManager, `countryIds=${eg},${gz}`).expect(403);
      expect(refused.body).toMatchObject({ error: 'permission_needed', params: { needsPermission: 'dashboard', countryName: 'Gaza' } });
      await blocks(await h.login(await h.newUser([[eg, 'intake_only']])), `countryIds=${eg}`).expect(403);
      await blocks(egManager, `countryIds=${eg},${eg}`).expect(422);
      expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
    });

    it('lists the combined tags in tag order, whichever country holds them', async () => {
      const gzB = await household(gz, 1);
      await tag(gzB.persons[0]!, gz, 'widower'); // sort order 2: between widow (1, both countries) and amputee (3, Egypt only)
      const res = await blocks(bothManager, `countryIds=${eg},${gz}`).expect(200);
      expect(res.body.combined.byTag.map((r: { key: string }) => r.key)).toEqual(['widow', 'widower', 'amputee']);
    });
  });
});

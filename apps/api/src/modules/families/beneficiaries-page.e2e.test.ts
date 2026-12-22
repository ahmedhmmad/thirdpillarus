import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { HouseholdsService } from './households.service';

type H = Awaited<ReturnType<typeof startHarness>>;

/** The Beneficiaries page as the mockup shows it: every country at once, totals, aid this year, review counts and the CSV. */
describe('beneficiaries page', () => {
  let h: H;
  let gz: string, eg: string, wb: string;
  let admin: Session, cw: Session, cm: Session, viewer: Session;
  let program: string, cwId: string;

  async function family(country: string, name: string, o: { status?: string; kids?: number; ref?: string } = {}) {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,$2,'single_mother','staff','ar',$3) returning id`,
      [country, o.status ?? 'active', o.ref ?? null]);
    const head = randomUUID();
    await h.admin(`insert into persons (id, country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'head',$4,'1985-01-01','female')`, [head, country, hh!.id, name]);
    for (let i = 0; i < (o.kids ?? 0); i++) {
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'child','Kid','2015-01-01')`, [country, hh!.id]);
    }
    return { id: hh!.id, head };
  }
  async function aid(country: string, f: { id: string; head: string }, minor: number, date: string) {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.user_id', $1, true)`, [cwId]); // the event needs its logging user
      await c.query(`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor)
     values ($1,$2,$3,$3,$4,'monthly_cash','cash',$5,'USD','sadaqah','pool',$6,1,$5)`, [country, f.id, f.head, program, minor, date]);
      await c.query('commit');
    } finally {
      await c.end();
    }
  }
  const get = (path: string, s: Session, country = gz) => h.get(path, s).set('x-country-id', country);
  const year = new Date().getUTCFullYear();

  beforeAll(async () => {
    h = await startHarness();
    [gz, eg, wb] = [h.country('GZ'), h.country('EG'), h.country('WB')];
    admin = await h.login(await h.newUser([[gz, 'system_admin'], [eg, 'system_admin'], [wb, 'system_admin']]));
    const cwUser = await h.newUser([[gz, 'case_worker']]);
    cwId = cwUser.id;
    cw = await h.login(cwUser);
    cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    program = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('page_prog', 'ب', 'Page program') returning id`))[0]!.id;
    const a = await family(gz, 'Alia', { kids: 2, ref: 'TP-GZ-70001' });
    await family(eg, 'Basma', { kids: 1, ref: 'TP-EG-70001' });
    await family(gz, 'Chadia', { status: 'pending_review' });
    await family(gz, 'Denied', { status: 'denied', kids: 5 });
    await aid(gz, a, 15000, `${year}-01-01`);
    await aid(gz, a, 9900, `${year - 1}-06-01`);
  });
  afterAll(() => h?.stop());

  const names = (r: { body: { items: Array<{ head: { nameEn: string } }> } }) => r.body.items.map((i) => i.head.nameEn);

  it('lists several countries in one name order, each row naming its country, and pages across them', async () => {
    const qs = `countryIds=${gz},${eg}&limit=2`;
    const one = await get(`/api/households?${qs}`, admin).expect(200);
    expect(names(one)).toEqual(['Alia', 'Basma']);
    expect(one.body.items.map((i: { countryId: string }) => i.countryId)).toEqual([gz, eg]);
    const two = await get(`/api/households?${qs}&cursor=${encodeURIComponent(one.body.nextCursor)}`, admin).expect(200);
    expect(names(two)).toEqual(['Chadia', 'Denied']);
  });

  it('searches every listed country', async () => {
    expect(names(await get(`/api/households?countryIds=${gz},${eg}&q=Basma`, admin).expect(200))).toEqual(['Basma']);
    expect(names(await get(`/api/households?countryIds=${gz},${eg}&q=TP-EG-70001`, admin).expect(200))).toEqual(['Basma']);
  });

  it('finds a local phone number in every listed country, whatever their phone codes', async () => {
    const f = await family(gz, 'Phoned', { status: 'inactive' });
    const [n] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970599777001') returning id`);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, f.head, n!.id]);
    for (const q of ['0599777001', '%2B970599777001']) {
      expect(names(await get(`/api/households?countryIds=${gz},${eg}&q=${q}`, admin).expect(200))).toEqual(['Phoned']);
    }
  });

  it('gives the approval day of the country, not the UTC day', async () => {
    const f = await family(gz, 'Late approval', { status: 'inactive', ref: 'TP-GZ-70099' });
    await h.admin(`update households set approved_at = '2026-12-31T22:30:00Z' where id = $1`, [f.id]); // 00:30 on 1 January in Gaza
    expect((await get('/api/households?q=TP-GZ-70099', admin).expect(200)).body.items[0]).toMatchObject({ approvedOn: '2027-01-01' });
    expect((await get('/api/households.csv?q=TP-GZ-70099', admin).expect(200)).text).toContain(',2027-01-01,');
  });

  it('exports nothing from a locked country, for any role, and names it in the language asked', async () => {
    await h.admin(`update countries set locked_at = now() where id = $1`, [eg]);
    try {
      for (const path of [`/api/households.csv?countryIds=${gz},${eg}`, `/api/programs/${program}/members.csv`]) {
        const r = await get(path, admin, path.includes('members') ? eg : gz).set('Accept-Language', 'ar').expect(423);
        expect(r.body).toMatchObject({ error: 'country_locked', params: { countryName: 'مصر' } });
      }
      await get('/api/households.csv', admin).expect(200);
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [eg]);
    }
  });

  it('refuses a CSV that would leave families out, instead of cutting it short', async () => {
    const svc = h.app.get(HouseholdsService);
    const max = svc.csvMaxRows;
    svc.csvMaxRows = 1;
    try {
      const r = await get('/api/households.csv', admin).expect(422);
      expect(r.body).toMatchObject({ error: 'export_too_large', params: { max: '1' } });
      await get('/api/households.csv?q=TP-GZ-70001', admin).expect(200);
    } finally {
      svc.csvMaxRows = max;
    }
  });

  it('names the missing permission when the user has a role in the country but may not export it', async () => {
    const mixed = await h.login(await h.newUser([[gz, 'country_manager'], [eg, 'case_worker']]));
    expect((await get(`/api/households.csv?countryIds=${gz},${eg}`, mixed).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'export' });
  });

  it('refuses a country the user cannot read, and without countryIds stays in the header country', async () => {
    for (const path of ['/api/households', '/api/households/summary', '/api/review/counts']) {
      const r = await get(`${path}?countryIds=${gz},${eg}`, cw).expect(403);
      expect(r.body.error).toBe('country_not_allowed');
    }
    expect(names(await get('/api/households', admin, eg).expect(200))).toEqual(['Basma']);
  });

  it('shows aid received this year in USD and the last assistance date', async () => {
    const r = await get('/api/households', cw).expect(200);
    expect(r.body.items[0]).toMatchObject({ receivedYtdUsd: '150.00', lastAssistanceOn: `${year}-01-01` });
    expect(r.body.items[1]).toMatchObject({ receivedYtdUsd: '0.00', lastAssistanceOn: null });
  });

  it('counts adults and dependents on record, and the families the filter matches', async () => {
    const r = await get(`/api/households/summary?countryIds=${gz},${eg}&status=active`, admin).expect(200);
    expect(r.body).toEqual({ adults: 3, dependents: 3, total: 2 }); // the denied family is not on record
  });

  it('exports the filtered list as CSV to holders of export only, and audits it', async () => {
    const audited = async () => (await h.admin(`select 1 from audit_log where action = 'households_exported'`)).length;
    const before = await audited();
    const res = await get('/api/households.csv?status=active', cm).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toContain('Alia');
    expect(res.text).not.toContain('Chadia');
    expect(await audited()).toBe(before + 1);
    await get('/api/households.csv', viewer).expect(403);
    await get(`/api/households.csv?countryIds=${gz},${eg}`, cm).expect(403);
  });

  it('counts open review items per kind, only the kinds the caller may see', async () => {
    const f = await family(gz, 'Review me', { status: 'pending_review' });
    await h.admin(`insert into review_items (country_id, household_id, kind) values ($1,$2,'application'), ($1,$2,'missing_documents')`, [gz, f.id]);
    const r = await get('/api/review/counts', cw).expect(200);
    expect(r.body.kinds).toMatchObject({ application: 1, missing_documents: 1, reply: 0, same_home: 0 });
    expect(r.body.kinds).not.toHaveProperty('zakat_review');
    expect(r.body.total).toBe(2);
    expect((await get('/api/review/counts?mine=true', cw).expect(200)).body.total).toBe(0);
  });

  it('says on a review item how it came in, how many people, who it waits for and what is missing', async () => {
    const f = await family(gz, 'Waiting', { status: 'pending_review', kids: 2 });
    await h.admin(`update households set case_worker_id = $2, intake_source = 'public_link' where id = $1`, [f.id, cwId]);
    const [type] = await h.admin<{ id: string; name_en: string }>(`select id, name_en from document_types where area = 'general' order by name_en limit 1`);
    await h.admin(`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason) values ($1,$2,$3,$4,'general','missing','being_issued')`, [gz, f.id, f.head, type!.id]);
    await h.admin(`insert into review_items (country_id, household_id, kind) values ($1,$2,'missing_documents')`, [gz, f.id]);
    const r = await get('/api/review?mine=true', cw).expect(200);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({
      household: { source: 'public_link', people: 3 }, missingDocuments: [{ nameEn: type!.name_en, people: 1 }], assignee: { nameEn: expect.any(String) }, decider: null,
    });
    expect((await get('/api/households?source=public_link', cw).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([f.id]);
  });

  it('sums up what was decided in a period', async () => {
    const f = await family(gz, 'Decided');
    const done = (kind: string, decision: unknown, at: string) => h.admin(
      `insert into review_items (country_id, household_id, kind, status, decision, decided_at) values ($1,$2,$3,'done',$4::jsonb,$5)`, [gz, f.id, kind, JSON.stringify(decision), at]);
    await done('application', { decision: 'approve' }, '2026-03-05T10:00:00Z');
    await done('application', { decision: 'deny' }, '2026-03-10T10:00:00Z');
    await done('missing_documents', {}, '2026-03-10T11:00:00Z');
    const span = 'since=2026-03-06T00:00:00Z&until=2026-03-11T00:00:00Z';
    expect((await get(`/api/review/done-counts?${span}`, cw).expect(200)).body).toEqual({ total: 2, approve: 0, waiting_list: 0, deny: 1 });
    expect((await get(`/api/review?view=done&${span}`, cw).expect(200)).body.items).toHaveLength(2);
  });

  it('counts program members by status, and active members of every program', async () => {
    const f = await family(gz, 'Member');
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [program, gz]);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status, started_on) values ($1,$2,$3,'active','2026-01-05')`, [gz, f.id, program]);
    const r = await get(`/api/programs/${program}/members?status=completed`, cw).expect(200);
    expect(r.body.counts).toEqual({ all: 1, active: 1, waiting_list: 0, completed: 0, ended: 0 });
    const search = async (q: string) => (await get(`/api/programs/${program}/members?q=${encodeURIComponent(q)}`, cw).expect(200)).body.rows.map((x: { name: string }) => x.name);
    expect(await search('memb')).toEqual(['Member']);
    expect(await search('nobody')).toEqual([]);
    expect((await get('/api/programs/active-counts', cw).expect(200)).body).toEqual({ counts: { [program]: 1 } });
  });
});

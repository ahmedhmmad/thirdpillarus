import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Item = { id: string; strength: string; status: string; reasons: string[]; assignedTo: string | null; families: Array<{ id: string; caseWorker: string | null }> };

describe('possible same home', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let cw1: { id: string; name: string };
  let cw2: { id: string; name: string };
  let egMgr: Session;
  let sharia: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const list = (s: Session = worker) => inGz(h.get('/api/home-matches', s));
  const act = (id: string, action: string, s: Session = worker) => inGz(h.post(`/api/home-matches/${id}/${action}`, s, {}));

  async function household(details: string, o: { caseWorker?: string; createdAt?: string; sharesWith?: string; area?: string } = {}) {
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, intake_source, preferred_language, case_worker_id, address, housing, created_at)
       values ($1,'active','staff','ar',$2,$3::jsonb,$4::jsonb,coalesce($5::timestamptz, now())) returning id`,
      [gz, o.caseWorker ?? null, JSON.stringify({ governorate: 'Gaza', area: o.area ?? 'Rimal', details }), JSON.stringify({ type: 'renting', ...(o.sharesWith ? { sharesWith: o.sharesWith } : {}) }), o.createdAt ?? null]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','female')`, [gz, x!.id, `Head ${randomUUID().slice(0, 6)}`]);
    return x!.id;
  }
  /** A pair recorded as the nightly job records it. */
  async function pair(details: string, o: Parameters<typeof household>[1] = {}, o2: Parameters<typeof household>[1] = {}) {
    const a = await household(details, o);
    const b = await household(details, o2);
    await h.admin(`select app.home_match_record($1, $2, 'high', '["same_area","same_name","same_units"]'::jsonb)`, [a, b]);
    const [r] = await h.admin<{ id: string }>(`select id from home_match_reviews where $1 in (household_a, household_b)`, [a]);
    return { a, b, id: r!.id };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const u = await h.newUser([[gz, 'case_worker']]);
    worker = await h.login(u);
    const u1 = await h.newUser([[gz, 'case_worker']]);
    const u2 = await h.newUser([[gz, 'case_worker']]);
    const names = await h.admin<{ id: string; name_en: string }>(`select id, name_en from users where id = any ($1::uuid[])`, [[u1.id, u2.id]]);
    const nameOf = (id: string) => names.find((n) => n.id === id)!.name_en;
    cw1 = { id: u1.id, name: nameOf(u1.id) };
    cw2 = { id: u2.id, name: nameOf(u2.id) };
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
    sharia = await h.login(await h.newUser([[gz, 'sharia_reviewer']]));
  });
  afterAll(() => h?.stop());

  it('the check on intake save records the new family against an existing one', async () => {
    const old = await household('Al Amal, bldg 12, 3rd floor, apt 7', { area: 'Sheikh Radwan' });
    const members = [
      named({ key: 'mum', nameEn: 'Intake mum', dob: '1985-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head', maritalStatus: 'widowed' }),
      named({ key: 'kid', nameEn: 'Intake kid', dob: '2015-03-03', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'child' }),
    ];
    const payload = completeIntake({
      familyType: 'single_mother', units: [{ key: 'u1', headKey: 'mum', members }],
      address: { governorate: 'Gaza', area: 'Sheikh Radwan' }, housing: 'renting',
      answers: { family: { buildingName: 'Al-Amal', buildingNumber: '12', floor: '3', apartment: '7' } },
      children: [{ personKey: 'kid', schooling: 'in_school' }], fatherDetails: { status: { status: 'deceased' } },
      consent: { privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: members.map((m) => ({ personKey: m.key, agreed: true })) },
    }, { country: 'GZ' });
    const d = await inGz(h.post('/api/intake/drafts', worker, {})).expect(201);
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, worker, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, worker, {})).set('Idempotency-Key', randomUUID());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const created = res.body.householdIds[0] as string;
    const rows = await h.admin<{ strength: string; status: string }>(`select strength, status from home_match_reviews where $1 in (household_a, household_b) and $2 in (household_a, household_b)`, [old, created]);
    expect(rows).toEqual([{ strength: 'high', status: 'open' }]);
  });

  it('visit assigned to newer family\'s case worker; undo reopens it', async () => {
    const p = await pair('Mawasi camp tent B-12', { caseWorker: cw1.id, createdAt: '2026-02-01' }, { caseWorker: cw2.id, createdAt: '2026-10-24' });
    const r = await act(p.id, 'visit').expect(201);
    expect(r.body).toMatchObject({ status: 'visit', assignedTo: cw2.name });
    expect((r.body as Item).families.map((f) => f.caseWorker).sort()).toEqual([cw1.name, cw2.name].sort());
    expect((await act(p.id, 'visit').expect(409)).body.error).toBe('home_match_already_decided');
    expect((await act(p.id, 'undo').expect(201)).body).toMatchObject({ status: 'open', assignedTo: null });
  });

  it('link creates household_links same_home; undo removes it (only it)', async () => {
    const p = await pair('UNRWA school classroom 4');
    await h.admin(`insert into household_links (country_id, household_id, linked_household_id, reason) values ($1,$2,$3,'relative')`, [gz, p.a, await household('Elsewhere')]);
    await act(p.id, 'link').expect(201);
    const links = () => h.admin<{ reason: string }>(`select reason from household_links where household_id in ($1, $2) order by reason`, [p.a, p.b]);
    expect((await links()).map((l) => l.reason)).toEqual(['relative', 'same_home']);
    const [rev] = await h.admin<{ status: string; link_id: string }>(`select status, link_id from home_match_reviews where id = $1`, [p.id]);
    expect(rev!.status).toBe('linked');
    expect((await act(p.id, 'dismiss').expect(409)).body.error).toBe('home_match_already_decided');
    expect((await act(p.id, 'undo').expect(201)).body.status).toBe('open');
    expect((await links()).map((l) => l.reason)).toEqual(['relative']);
    expect((await act(p.id, 'undo').expect(409)).body.error).toBe('home_match_nothing_to_undo');
    // linked again, the nightly check skips the pair
    await act(p.id, 'link').expect(201);
    expect((await h.admin<{ r: string }>(`select app.home_match_record($1, $2, 'high', '[]'::jsonb) as r`, [p.b, p.a]))[0]!.r).toBe('skipped');
  });

  it('dismiss keeps the pair closed until an address changes', async () => {
    const p = await pair('Nour tower flat 21');
    await act(p.id, 'dismiss').expect(201);
    const record = async () => (await h.admin<{ r: string }>(`select app.home_match_record($1, $2, 'high', '[]'::jsonb) as r`, [p.a, p.b]))[0]!.r;
    expect(await record()).toBe('skipped');
    await h.admin(`update households set address = jsonb_set(address, '{details}', '"Nour tower, flat 21"') where id = $1`, [p.b]);
    expect(await record()).toBe('reopened');
  });

  it('totals', async () => {
    await household('Lone house', { sharesWith: 'related' });
    await household('Other lone house', { sharesWith: 'none' });
    const before = (await list().expect(200)).body;
    const p = await pair('Sea view building flat 9', { sharesWith: 'unrelated' }, { sharesWith: 'related' });
    const mid = (await list().expect(200)).body;
    expect(mid.totals.waiting).toBe(before.totals.waiting + 1);
    expect(mid.totals.familiesSharing).toBe(before.totals.familiesSharing + 2);
    await act(p.id, 'link').expect(201);
    const after = (await list().expect(200)).body;
    expect(after.totals).toEqual({ waiting: before.totals.waiting, linkedThisMonth: before.totals.linkedThisMonth + 1, familiesSharing: before.totals.familiesSharing + 2 });
    expect((after.items as Item[]).find((i) => i.id === p.id)).toMatchObject({ status: 'linked', strength: 'high' });
  });

  it('View Only sees the pairs but link, visit, dismiss and undo are refused 403; a System Admin may decide', async () => {
    const p = await pair('Watched building flat 6');
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    const blind = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'beneficiaries','revoke')`, [blind.id, gz]);
    const blindSession = await h.login(blind);
    expect(((await list(viewer).expect(200)).body.items as Item[]).some((i) => i.id === p.id)).toBe(true);
    for (const action of ['link', 'visit', 'dismiss', 'undo']) {
      expect((await act(p.id, action, viewer).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'records_edit' });
      // editing records is not enough without `beneficiaries`
      expect((await act(p.id, action, blindSession).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'beneficiaries' });
    }
    expect(await h.admin(`select status from home_match_reviews where id = $1`, [p.id])).toEqual([{ status: 'open' }]);
    expect(await h.admin(`select id from household_links where household_id in ($1, $2)`, [p.a, p.b])).toEqual([]);
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    await act(p.id, 'link', admin).expect(201);
  });

  it('other country cannot see; staff without beneficiaries are refused', async () => {
    const p = await pair('Hidden building flat 5');
    const eglist = await h.get('/api/home-matches', egMgr).set('x-country-id', eg).expect(200);
    expect((eglist.body.items as Item[]).some((i) => i.id === p.id)).toBe(false);
    expect(eglist.body.totals.waiting).toBe(0);
    await h.post(`/api/home-matches/${p.id}/link`, egMgr, {}).set('x-country-id', eg).expect(404);
    await h.get('/api/home-matches', egMgr).set('x-country-id', gz).expect(403);
    await list(sharia).expect(403);
    await act(p.id, 'jump').expect(422);
  });
});

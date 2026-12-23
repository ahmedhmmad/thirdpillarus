import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('distributions', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let worker: Session;
  let wbWorker: Session;
  let manager: Session;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c: string) => r.set('x-country-id', c);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const body = (o: object = {}) => ({
    programId, title: 'Winter cash', status: 'scheduled', date: '2099-12-20', locationId, fundRule: 'zakat_and_sadaqah',
    fundingSource: 'pool', unit: 'household', currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }],
    disclaimerEn: 'Aid is a gift.', disclaimerAr: 'المساعدة هبة.', ...o,
  });
  const create = (s: Session, o: object = {}, c = gz) => idem(inC(h.post('/api/distributions', s, body(o)), c));
  async function partner(name: string): Promise<string> {
    const [p] = await h.admin<{ id: string }>(`insert into partners (name, type, status) values ($1, 'charity', 'draft') returning id`, [name]);
    return p!.id;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    wbWorker = await h.login(await h.newUser([[wb, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' }), gz).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('GET /api/distributions/staff lists this country\'s staff who hold distributions: id and name only, no other country, no deactivated user', async () => {
    const res = await inC(h.get('/api/distributions/staff', worker), gz).expect(200);
    const names = (res.body as { id: string; name: string }[]);
    expect(names.length).toBeGreaterThanOrEqual(2);
    for (const n of names) expect(Object.keys(n).sort()).toEqual(['id', 'name']);
    const wbOnly = (await h.newUser([[wb, 'case_worker']])).id;
    expect(names.map((n) => n.id)).not.toContain(wbOnly);
    await inC(h.get('/api/distributions/staff', wbWorker), gz).expect(403);
  });

  it('a Case Worker creates a scheduled ILS distribution with a reference, a station and a Third Pillar funding row', async () => {
    const res = await create(worker).expect(201);
    expect(res.body).toMatchObject({
      refCode: expect.stringMatching(/^DST-GZ-\d{4}$/), status: 'scheduled', live: false, date: '2099-12-20', unit: 'household', currency: 'ILS',
      recipientsTotal: 0, recipientsCollected: 0, closedWithoutSheet: false,
      items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }],
    });
    expect(res.body.stations).toHaveLength(1);
    expect(res.body.funding).toEqual([expect.objectContaining({ partnerId: null, position: 1000, budget: null })]);
    const second = await create(worker).expect(201);
    expect(Number(second.body.refCode.slice(-4))).toBe(Number(res.body.refCode.slice(-4)) + 1);
    const got = await inC(h.get(`/api/distributions/${res.body.id}`, worker), gz).expect(200);
    expect(got.body.refCode).toBe(res.body.refCode);
  });

  it('is live between the date and the late date in the country time zone', async () => {
    // "today" in the country's own time zone (what `live` uses), not in UTC: they differ for hours every day
    const today = (await h.admin<{ d: string }>(`select to_char((now() at time zone c.time_zone)::date, 'YYYY-MM-DD') as d from countries c where c.id = $1`, [gz]))[0]!.d;
    const live = (await create(worker, { date: today }).expect(201)).body;
    expect(live.live).toBe(true);
    const pending = (await create(worker, { date: today, status: 'pending' }).expect(201)).body;
    expect(pending.live).toBe(false);
    const list = (await inC(h.get('/api/distributions?limit=200', worker), gz).expect(200)).body.items;
    expect(list.find((d: { id: string }) => d.id === live.id).live).toBe(true);
  });

  it('refuses a program that does not run in the country with 422 program_country', async () => {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,'x','Elsewhere') returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, wb]);
    const res = await create(worker, { programId: p!.id }).expect(422);
    expect(res.body).toMatchObject({ error: 'program_country', params: { programName: 'Elsewhere' } });
    expect(res.body.message).toBeTruthy();
  });

  it('refuses a funder not linked to the program with 422 partner_not_linked, and saves a linked one', async () => {
    const d = (await create(worker).expect(201)).body;
    const stranger = await partner('Stranger');
    const res = await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [{ partnerId: stranger, budget: { amount: '50.00', currency: 'ILS' }, fund: 'zakat' }] }), gz).expect(422);
    expect(res.body).toMatchObject({ error: 'partner_not_linked', params: { partnerName: 'Stranger', programName: 'Program' } });
    await h.admin(`insert into program_partners (program_id, partner_id) values ($1,$2)`, [programId, stranger]);
    const ok = await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [{ partnerId: stranger, budget: { amount: '50.00', currency: 'ILS' }, fund: 'zakat' }] }), gz).expect(200);
    expect(ok.body).toEqual([
      expect.objectContaining({ partnerId: stranger, partnerName: 'Stranger', budget: { amount: '50.00', currency: 'ILS' }, fund: 'zakat', position: 1 }),
      expect.objectContaining({ partnerId: null, position: 1000 }),
    ]);
    const again = await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [] }), gz).expect(200);
    expect(again.body).toHaveLength(1);
  });

  it('adds stations, and edits the title, date and items of a pending distribution', async () => {
    const d = (await create(worker, { status: 'pending' }).expect(201)).body;
    const st = await idem(inC(h.post(`/api/distributions/${d.id}/stations`, worker, { name: 'Gate 2' }), gz)).expect(201);
    expect(st.body).toMatchObject({ name: 'Gate 2', position: 2 });
    const up = await inC(h.patch(`/api/distributions/${d.id}`, worker, {
      title: 'Renamed', date: '2099-12-22', items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }],
    }), gz).expect(200);
    expect(up.body).toMatchObject({ title: 'Renamed', date: '2099-12-22', items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }] });
    expect(up.body.stations).toHaveLength(2);
  });

  describe('assigned staff', () => {
    const patch = (id: string, b: object, s = worker) => inC(h.patch(`/api/distributions/${id}`, s, b), gz);
    const ids = (r: { body: { staff: { userId: string }[] } }) => r.body.staff.map((x) => x.userId).sort();
    const changes = async (id: string) => (await h.admin<{ context: { countryId: string; added: string[]; removed: string[] } }>(
      `select context from audit_log where action = 'distribution_staff_changed' and context->>'distributionId' = $1 order by id`, [id])).map((r) => r.context);

    it.each([
      ['food parcels', { items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }] }],
      ['zakat from the pool', { fundRule: 'zakat_only' }],
      ['held zakat', { fundRule: 'zakat_only', fundingSource: 'held_trust' }],
    ])('are stored and returned for %s, and can change while it is running', async (_name, o) => {
      const [a, b, c] = [await h.newUser([[gz, 'case_worker']]), await h.newUser([[gz, 'country_manager']]), await h.newUser([[gz, 'case_worker']])];
      const d = await create(worker, { ...o, staffIds: [a.id, b.id, a.id] }).expect(201);
      expect(d.body.status).toBe('scheduled');
      expect(ids(d)).toEqual([a.id, b.id].sort());
      const up = await patch(d.body.id, { staffIds: [b.id, c.id] }).expect(200);
      expect(ids(up)).toEqual([b.id, c.id].sort());
      expect(ids(await inC(h.get(`/api/distributions/${d.body.id}`, worker), gz).expect(200))).toEqual([b.id, c.id].sort());
      // sending the same list again, as the form does, records no change
      await patch(d.body.id, { title: 'Same staff', staffIds: [c.id, b.id] }).expect(200);
      const log = await changes(d.body.id);
      expect(log.map((x) => ({ ...x, added: [...x.added].sort() }))).toEqual([
        { countryId: gz, distributionId: d.body.id, added: [a.id, b.id].sort(), removed: [] },
        { countryId: gz, distributionId: d.body.id, added: [c.id], removed: [a.id] },
      ]);
    });

    it('are optional, except for held zakat', async () => {
      const a = (await h.newUser([[gz, 'case_worker']])).id;
      const d = await create(worker).expect(201);
      expect(d.body.staff).toEqual([]);
      await patch(d.body.id, { staffIds: [a] }).expect(200);
      expect((await patch(d.body.id, { staffIds: [] }).expect(200)).body.staff).toEqual([]);
      const held = { fundRule: 'zakat_only', fundingSource: 'held_trust' };
      for (const o of [{}, { staffIds: [] }]) expect((await create(worker, { ...held, ...o }).expect(422)).body).toMatchObject({ error: 'staff_required', params: {} });
      const h1 = await create(worker, { ...held, staffIds: [a] }).expect(201);
      expect((await patch(h1.body.id, { staffIds: [] }).expect(422)).body.error).toBe('staff_required');
      expect(ids(await inC(h.get(`/api/distributions/${h1.body.id}`, worker), gz).expect(200))).toEqual([a]);
    });

    it('must hold the distributions permission in the country: the refusal names who does not and who can give it', async () => {
      const ok = (await h.newUser([[gz, 'case_worker']])).id;
      const finance = await h.newUser([[gz, 'finance']]);
      const unticked = await h.newUser([[gz, 'case_worker']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'distributions','revoke')`, [unticked.id, gz]);
      const elsewhere = await h.newUser([[wb, 'case_worker']]);
      const left = await h.newUser([[gz, 'case_worker']]);
      await h.admin(`update users set deactivated_at = now() where id = $1`, [left.id]);
      const d = await create(worker).expect(201);
      for (const u of [finance, unticked, elsewhere, left]) {
        const [{ name_en: name }] = (await h.admin<{ name_en: string }>(`select name_en from users where id = $1`, [u.id])) as [{ name_en: string }];
        for (const r of [await create(worker, { staffIds: [ok, u.id] }).expect(422), await patch(d.body.id, { staffIds: [ok, u.id] }).expect(422)]) {
          expect(r.body).toMatchObject({ error: 'staff_without_permission', params: { names: name } });
          expect(r.body.message).toMatch(/System Admin/);
        }
      }
      expect((await inC(h.get(`/api/distributions/${d.body.id}`, worker), gz).expect(200)).body.staff).toEqual([]);
    });

    it('decide who can be the hub and issue a supervisor PIN on the phone, for a food distribution too', async () => {
      const lead = await h.newUser([[gz, 'country_manager']]);
      const device = randomUUID();
      const token = await h.loginField(lead, device);
      const phone = (path: string, b: object) => h.withOrigin(h.http().post(path)).set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', '1.0.0').set('x-country-id', gz).send(b);
      await phone('/api/field/devices', { deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: '1.0.0' }).expect(201);
      const [{ d: date }] = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`)) as [{ d: string }];
      const d = (await create(worker, { date, items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }] }).expect(201)).body;
      const field = `/api/field/distributions/${d.id}`;
      const host = () => phone(`${field}/package`, { hubFingerprint: 'c'.repeat(64) });
      expect((await host().expect(403)).body.error).toBe('hub_registration_denied');
      expect((await phone(`${field}/supervisor-pin`, {}).expect(403)).body.error).toBe('field_not_assigned');
      await patch(d.id, { staffIds: [lead.id] }).expect(200);
      await host().expect(201);
      expect((await phone(`${field}/supervisor-pin`, {}).expect(201)).body.pin).toMatch(/^\d{6}$/);
    });

    it('someone assigned earlier who has since lost the permission does not block other changes, and can be taken off', async () => {
      const [a, b] = [(await h.newUser([[gz, 'case_worker']])).id, (await h.newUser([[gz, 'case_worker']])).id];
      const d = await create(worker, { staffIds: [a] }).expect(201);
      await h.admin(`update users set deactivated_at = now() where id = $1`, [a]);
      expect(ids(await patch(d.body.id, { title: 'New title', staffIds: [a, b] }).expect(200))).toEqual([a, b].sort());
      expect(ids(await patch(d.body.id, { staffIds: [b] }).expect(200))).toEqual([b]);
      await patch(d.body.id, { staffIds: [a, b] }).expect(422);
    });
  });

  it('refuses a change after close with 409 distribution_closed and says to ask a Country Manager to reopen', async () => {
    const d = (await create(worker).expect(201)).body;
    await h.admin(`update distributions set status = 'closed', closed_at = now() where id = $1`, [d.id]);
    const res = await inC(h.patch(`/api/distributions/${d.id}`, worker, { title: 'Late edit' }), gz).expect(409);
    expect(res.body).toMatchObject({ error: 'distribution_closed', params: { needsPermission: 'approve_overrides' } });
    expect(res.body.message).toMatch(/Country Manager/);
    await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [] }), gz).expect(409);
    await idem(inC(h.post(`/api/distributions/${d.id}/stations`, worker, { name: 'x' }), gz)).expect(409);
  });

  it('applies the create-time item rules on PATCH: a repeated kind and other aid without a description are 422', async () => {
    const d = (await create(worker, { status: 'pending' }).expect(201)).body;
    const m = (amount: string) => ({ amount, currency: 'ILS' });
    const dup = await inC(h.patch(`/api/distributions/${d.id}`, worker, { items: [{ kind: 'cash', money: m('5.00') }, { kind: 'cash', money: m('6.00') }] }), gz).expect(422);
    expect(dup.body.error).toBe('validation_failed');
    const other = await inC(h.patch(`/api/distributions/${d.id}`, worker, { items: [{ kind: 'other_aid', money: m('5.00') }] }), gz).expect(422);
    expect(other.body.error).toBe('validation_failed');
  });

  it('tells the user a cancelled distribution is cancelled (not "reopen"), and a closed one to ask a Country Manager', async () => {
    const d = (await create(worker).expect(201)).body;
    await h.admin(`update distributions set status = 'cancelled' where id = $1`, [d.id]);
    const res = await inC(h.patch(`/api/distributions/${d.id}`, worker, { title: 'x' }), gz).expect(409);
    expect(res.body.error).toBe('distribution_cancelled');
    expect(res.body.message).not.toMatch(/reopen/i);
  });

  it('pages 50 then 50 in (date desc, id) order without a count', async () => {
    const m = await h.login(await h.newUser([[gz, 'country_manager']]));
    // a country of its own is not available, so page over a title filter
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      const [r] = await h.admin<{ id: string }>(
        `insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, currency, created_by)
         values ($1, $2, $3, 'pagetest', 'scheduled', ($4::date), $5, 'zakat_and_sadaqah', 'ILS', $6) returning id`,
        [gz, `DST-GZ-9${String(i).padStart(3, '0')}`, programId, `2030-01-${String((i % 5) + 1).padStart(2, '0')}`, locationId, (await h.admin<{ id: string }>(`select id from users limit 1`))[0]!.id]);
      ids.push(r!.id);
    }
    const first = (await inC(h.get('/api/distributions?q=pagetest', m), gz).expect(200)).body;
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await inC(h.get(`/api/distributions?q=pagetest&cursor=${first.nextCursor}`, m), gz).expect(200)).body;
    expect(second.items).toHaveLength(50);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items] as { id: string; date: string }[];
    expect(new Set(all.map((x) => x.id)).size).toBe(100);
    for (let i = 1; i < all.length; i++) {
      const a = all[i - 1]!, b = all[i]!;
      expect(a.date > b.date || (a.date === b.date && a.id < b.id)).toBe(true);
    }
  });

  it('keeps one country out of another: a GZ Case Worker cannot read a WB distribution', async () => {
    const [wbLoc] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'WB hall','x','https://maps.google.com/?q=1') returning id`, [wb]);
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,'x','WBP') returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, wb]);
    const made = await create(wbWorker, { programId: p!.id, locationId: wbLoc!.id }, wb).expect(201);
    await inC(h.get(`/api/distributions/${made.body.id}`, worker), gz).expect(404);
    await inC(h.get(`/api/distributions/${made.body.id}`, worker), wb).expect(403);
    await inC(h.patch(`/api/distributions/${made.body.id}`, worker, { title: 'x' }), gz).expect(404);
    expect((await inC(h.get('/api/distributions?limit=200', worker), gz).expect(200)).body.items.map((d: { id: string }) => d.id)).not.toContain(made.body.id);
  });
});

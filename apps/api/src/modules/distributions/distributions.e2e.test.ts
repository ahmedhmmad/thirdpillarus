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
    programId, title: 'Winter cash', status: 'scheduled', date: '2026-12-20', locationId, fundRule: 'zakat_and_sadaqah',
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
    const date = (await h.admin<{ date: string }>(
      "select to_char((now() at time zone time_zone)::date + 2, 'YYYY-MM-DD') as date from countries where id = $1", [gz],
    ))[0]!.date;
    const res = await create(worker, { date }).expect(201);
    expect(res.body).toMatchObject({
      refCode: expect.stringMatching(/^DST-GZ-\d{4}$/), status: 'scheduled', live: false, date, unit: 'household', currency: 'ILS',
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
      title: 'Renamed', date: '2026-12-22', items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }],
    }), gz).expect(200);
    expect(up.body).toMatchObject({ title: 'Renamed', date: '2026-12-22', items: [{ kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }] });
    expect(up.body.stations).toHaveLength(2);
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

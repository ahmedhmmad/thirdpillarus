import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('outside aid', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let viewer: Session;
  let intakeOnly: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const household = async (country = gz) =>
    (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
  const base = { organisation: 'Red Crescent', aidType: 'Food parcel', fromDate: '2026-01-10' };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    intakeOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
  });
  afterAll(() => h?.stop());

  it('add and list outside aid', async () => {
    const hh = await household();
    const a = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, amount: '150.50', currency: 'USD', toDate: '2026-06-30', note: 'monthly' })).expect(201);
    expect(a.body).toMatchObject({ organisation: 'Red Crescent', aidType: 'Food parcel', amount: '150.50', currency: 'USD', fromDate: '2026-01-10', toDate: '2026-06-30', note: 'monthly' });
    await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, organisation: 'UNRWA', fromDate: '2026-03-01' })).expect(201);
    const list = await inGz(h.get(`/api/households/${hh}/outside-aid`, viewer)).expect(200);
    expect(list.body.items.map((i: { organisation: string }) => i.organisation)).toEqual(['UNRWA', 'Red Crescent']);
    // audited
    const audit = await h.admin(`select 1 from audit_log where table_name = 'outside_aid_entries' and action = 'INSERT'`);
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it('amount optional; an amount needs a currency', async () => {
    const hh = await household();
    const r = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, base)).expect(201);
    expect(r.body).toMatchObject({ amount: null, currency: null, toDate: null, note: null });
    await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, amount: '10' })).expect(422);
    await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, amount: '-5', currency: 'USD' })).expect(422);
  });

  it('to_date before from_date → 400 outside_aid_dates, on create and on change', async () => {
    const hh = await household();
    const bad = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, toDate: '2026-01-09' })).expect(400);
    expect(bad.body.error).toBe('outside_aid_dates');
    const ok = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, toDate: '2026-02-01' })).expect(201);
    const bad2 = await inGz(h.patch(`/api/households/${hh}/outside-aid/${ok.body.id}`, worker, { fromDate: '2026-03-01' })).expect(400);
    expect(bad2.body.error).toBe('outside_aid_dates');
  });

  it('change and delete an entry', async () => {
    const hh = await household();
    const e = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, { ...base, amount: '20', currency: 'ILS', note: 'x' })).expect(201);
    const p = await inGz(h.patch(`/api/households/${hh}/outside-aid/${e.body.id}`, worker, { amount: null, currency: null, note: null, organisation: 'WFP' })).expect(200);
    expect(p.body).toMatchObject({ organisation: 'WFP', amount: null, currency: null, note: null });
    await inGz(h.patch(`/api/households/${hh}/outside-aid/${e.body.id}`, worker, { amount: '5' })).expect(422);
    await inGz(h.del(`/api/households/${hh}/outside-aid/${e.body.id}`, worker)).expect(200);
    expect((await inGz(h.get(`/api/households/${hh}/outside-aid`, worker)).expect(200)).body.items).toEqual([]);
    await inGz(h.del(`/api/households/${hh}/outside-aid/${e.body.id}`, worker)).expect(404);
  });

  it('other country → not found', async () => {
    const other = await household(eg);
    await inGz(h.get(`/api/households/${other}/outside-aid`, worker)).expect(404);
    await inGz(h.post(`/api/households/${other}/outside-aid`, worker, base)).expect(404);
    const mine = await household();
    const e = await inGz(h.post(`/api/households/${mine}/outside-aid`, worker, base)).expect(201);
    await inGz(h.patch(`/api/households/${other}/outside-aid/${e.body.id}`, worker, { note: 'x' })).expect(404);
    await inGz(h.del(`/api/households/${other}/outside-aid/${e.body.id}`, worker)).expect(404);
  });

  it('reading needs records, writing needs records_edit', async () => {
    const hh = await household();
    await inGz(h.post(`/api/households/${hh}/outside-aid`, viewer, base)).expect(403);
    const e = await inGz(h.post(`/api/households/${hh}/outside-aid`, worker, base)).expect(201);
    await inGz(h.patch(`/api/households/${hh}/outside-aid/${e.body.id}`, viewer, { note: 'x' })).expect(403);
    await inGz(h.del(`/api/households/${hh}/outside-aid/${e.body.id}`, viewer)).expect(403);
    await inGz(h.get(`/api/households/${hh}/outside-aid`, intakeOnly)).expect(403);
  });
});

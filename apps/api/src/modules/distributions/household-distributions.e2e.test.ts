import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string; refCode: string; title: string };
type Mine = { id: string; refCode: string; status: string; date: string; unit: string; currency: string; recipient: { id: string; personId: string | null; status: string }; items: { kind: string; money: { amount: string } }[] };

describe('a household and its distributions (Log assistance, From a distribution)', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let finance: Session;
  let programId: string;
  let locationId: string;
  let manager: Session;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Winter parcels', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  const mine = async (hh: string, s: Session = worker) => (await inC(h.get(`/api/households/${hh}/distributions`, s)).expect(200)).body as Mine[];

  async function household(name: string): Promise<{ hh: string; head: string }> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [gz, hh!.id, name]);
    return { hh: hh!.id, head: p!.id };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('lists the distributions the household is on with its recipient row and the aid items; a family not on any gets an empty list', async () => {
    const f = await household('Amal');
    const none = await household('Nada');
    const d = await dist();
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [f.hh] }))).expect(201);
    const list = await mine(f.hh);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: d.id, refCode: d.refCode, status: 'scheduled', date: today, unit: 'household', fundRule: 'zakat_and_sadaqah', currency: 'ILS', recipient: { personId: null, status: 'waiting' } });
    expect(list[0]!.items).toMatchObject([{ kind: 'cash', money: { amount: '100.00' } }]);
    expect(await mine(none.hh)).toEqual([]);
  });

  it('refuses a caller without the distributions permission and answers empty for a household of another country', async () => {
    const f = await household('Salma');
    await inC(h.get(`/api/households/${f.hh}/distributions`, finance)).expect(403);
    const [other] = await h.admin<{ id: string }>(`select id from countries where code <> 'GZ' limit 1`);
    const res = await h.get(`/api/households/${f.hh}/distributions`, worker).set('x-country-id', other!.id);
    // The country guard decides: a worker with no role in the other country is refused (403).
    expect(res.status).toBe(403);
    // A household of another country, asked for under this country's header, is not visible: empty.
    const [hb] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [other!.id, `XC-${randomUUID().slice(0, 8)}`]);
    expect((await inC(h.get(`/api/households/${hb!.id}/distributions`, worker)).expect(200)).body).toEqual([]);
  });

  it('the household history names the distribution an event was collected at', async () => {
    const f = await household('Huda');
    const d = await dist({ title: 'Eid cash' });
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [f.hh] }))).expect(201);
    const rid = (await mine(f.hh))[0]!.recipient.id;
    await inC(h.post(`/api/distributions/${d.id}/collections`, worker, {
      id: randomUUID(), recipientId: rid, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
    })).expect(201);
    expect((await mine(f.hh))[0]!.recipient.status).toBe('collected');
    const hist = (await inC(h.get(`/api/households/${f.hh}/assistance`, worker)).expect(200)).body.items as { distributionId: string | null; distributionTitle: string | null }[];
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ distributionId: d.id, distributionTitle: 'Eid cash' });
  });
});

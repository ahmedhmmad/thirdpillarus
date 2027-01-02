import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('the controls of the Country settings page', () => {
  let h: H;
  let gz: string, eg: string, wb: string;
  let admin: Session, manager: Session;
  const jordan = { code: 'JO', nameEn: 'Jordan', nameAr: 'الأردن', currency: 'JOD', phoneCode: '+962', timeZone: 'Asia/Amman' };
  const save = (country: string, body: object, s = admin) => h.patch(`/api/countries/${country}/settings`, s, { settings: {}, ...body });
  const program = async (...countries: string[]) => {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    for (const c of countries) await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, c]);
    return p!.id;
  };
  const family = async (country: string) => (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
  const offered = async (p: string) => (await h.admin<{ country_id: string }>(`select country_id from program_countries where program_id = $1`, [p])).map((r) => r.country_id);
  const detach = (p: string, c: string, s = admin) => h.withOrigin(h.http().delete(`/api/programs/${p}/countries/${c}`)).set('Cookie', `bms_session=${s.session}; bms_csrf=${s.csrf}`).set('x-csrf-token', s.csrf);

  beforeAll(async () => {
    h = await startHarness();
    [gz, eg, wb] = [h.country('GZ'), h.country('EG'), h.country('WB')];
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  it('a System Admin adds a country and works in it at once; the same code, a bad value and anyone else are refused', async () => {
    await h.post('/api/countries', manager, jordan).expect(403);
    await h.post('/api/countries', admin, { ...jordan, timeZone: 'Amman' }).expect(422);
    const made = await h.post('/api/countries', admin, jordan).expect(201);
    expect(made.body).toMatchObject({ code: 'JO', nameAr: 'الأردن', currency: 'JOD', phoneCode: '+962', timeZone: 'Asia/Amman', settings: {}, lockedAt: null });
    const again = await h.post('/api/countries', admin, { ...jordan, nameEn: 'Other' }).expect(409);
    expect(again.body).toMatchObject({ error: 'country_code_exists', params: { code: 'JO' } });

    const jo = made.body.id as string;
    expect((await h.get('/api/countries', admin).expect(200)).body.items.map((c: { code: string }) => c.code)).toContain('JO');
    const me = (await h.get('/api/me', admin).expect(200)).body;
    expect(me.countries.find((c: { countryId: string }) => c.countryId === jo)?.permissions).toContain('country_settings');
    await save(jo, { settings: { helpline: '+962 6' } }).expect(200);
    const worker = await h.login(await h.newUser([[jo, 'case_worker']]));
    await h.post('/api/intake/drafts', worker, {}).set('x-country-id', jo).expect(201);
    // it opens to families only when its link is turned on
    const cfg = await h.withOrigin(h.http().get('/api/public/apply/JO/config')).set('x-bms-client-ip', '203.0.113.9').expect(200);
    expect(cfg.body).toMatchObject({ applicationsOpen: false, formLanguage: 'ar', gazaArrival: false, displacedHousing: true });
  });

  it('the currency changes while nothing is in it, then stays; the phone code can change', async () => {
    const made = await h.post('/api/countries', admin, { ...jordan, code: 'SY' }).expect(201);
    const c = made.body.id as string;
    expect((await save(c, { currency: 'USD', phoneCode: '+963' }).expect(200)).body).toMatchObject({ currency: 'USD', phoneCode: '+963' });
    await family(c);
    const no = await save(c, { currency: 'JOD', settings: { helpline: 'x' } }).expect(409);
    expect(no.body).toMatchObject({ error: 'country_currency_fixed', params: { currency: 'USD' } });
    const same = await save(c, { currency: 'USD', phoneCode: '+964' }).expect(200);
    expect(same.body).toMatchObject({ currency: 'USD', phoneCode: '+964', settings: {} }); // the refusal saved nothing
  });

  it('staff cannot start a registration where it is off, and finish one they had started', async () => {
    const worker = await h.login(await h.newUser([[wb, 'intake_only']]));
    const before = await h.post('/api/intake/drafts', worker, {}).set('x-country-id', wb).expect(201);
    await save(wb, { settings: { staffIntakeOpen: false } }).expect(200);
    const no = await h.post('/api/intake/drafts', worker, {}).set('x-country-id', wb).expect(409);
    expect(no.body).toMatchObject({ error: 'staff_intake_off', params: { countryName: 'West Bank' } });
    await h.put(`/api/intake/drafts/${before.body.id}`, worker, { payload: {} }).set('x-country-id', wb).expect(200);
    await save(wb, { settings: { staffIntakeOpen: true } }).expect(200);
    await h.post('/api/intake/drafts', worker, {}).set('x-country-id', wb).expect(201);
  });

  it('USD is refused for new distributions and assistance where it is off; the local currency is not', async () => {
    const p = await program(eg);
    const s = await h.login(await h.newUser([[eg, 'country_manager']]));
    const inEg = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', eg).set('Idempotency-Key', randomUUID());
    const locationId = (await h.post('/api/locations', s, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' }).set('x-country-id', eg).expect(201)).body.id;
    const dist = (currency: string) => inEg(h.post('/api/distributions', s, {
      programId: p, title: 'Cash', status: 'pending', date: '2099-12-20', locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
      currency, items: [{ kind: 'cash', money: { amount: '100.00', currency } }], disclaimerEn: 'A gift.', disclaimerAr: 'هبة.',
    }));
    await dist('USD').expect(201);
    await save(eg, { settings: { allowUsd: false } }).expect(200);
    expect((await dist('USD').expect(422)).body).toMatchObject({ error: 'usd_not_allowed', params: { countryName: 'Egypt', currency: 'EGP' } });
    await dist('EGP').expect(201);

    const hh = await family(eg);
    const [person] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, name_en, dob, gender, role_in_household) values ($1,$2,'A','1980-01-01','female','head') returning id`, [eg, hh]);
    const aid = (currency: string) => inEg(h.post('/api/assistance-events', s, {
      personId: person!.id, collectedByPersonId: person!.id, programId: p, type: 'rent', method: 'cash', money: { amount: '10.00', currency }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-12-01',
    }));
    expect((await aid('USD').expect(422)).body.error).toBe('usd_not_allowed');
    expect((await aid('EGP')).body.error).not.toBe('usd_not_allowed');

    // dollars already held for a person can still be paid out to them
    const finance = await h.login(await h.newUser([[eg, 'finance']]));
    const held = await inEg(h.post('/api/assistance-events', finance, {
      personId: person!.id, collectedByPersonId: person!.id, programId: p, type: 'rent', method: 'cash', money: { amount: '10.00', currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-12-01',
    }));
    expect(held.body.error).not.toBe('usd_not_allowed');
    expect(held.status).toBe(422); // no wakalah or held money here: a later check refuses it
  });

  it('a program leaves a country when nothing of it is going on there, and only there', async () => {
    const p = await program(gz, wb);
    await detach(p, gz, manager).expect(403);
    const [e] = await h.admin<{ id: string }>(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active') returning id`, [gz, await family(gz), p]);
    const busy = await detach(p, gz).expect(409);
    expect(busy.body).toMatchObject({ error: 'program_in_use', params: { programName: 'Program', families: 1, distributions: 0 } });
    await h.admin(`update enrollments set status = 'completed' where id = $1`, [e!.id]);

    const [loc] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'L','A','https://maps.google.com/?q=1,2') returning id`, [gz]);
    const [sch] = await h.admin<{ id: string }>(`insert into distribution_schedules (program_id, country_id, location_id, fund_rule) values ($1,$2,$3,'sadaqah_only') returning id`, [p, gz, loc!.id]);
    await h.admin(`insert into distribution_schedule_runs (schedule_id, period, country_id, date, blocked) values ($1,'2026-12-01',$2,'2026-12-01','no_amount')`, [sch!.id, gz]);
    expect((await detach(p, gz).expect(409)).body).toMatchObject({ error: 'program_schedule_on', params: { programName: 'Program' } });
    await h.admin(`update distribution_schedules set active = false where id = $1`, [sch!.id]);

    await detach(p, gz).expect(200);
    await detach(p, gz).expect(200); // again changes nothing
    expect(await offered(p)).toEqual([wb]);
    expect(await h.admin(`select 1 from enrollments where id = $1`, [e!.id])).toHaveLength(1);
    await h.post(`/api/programs/${p}/countries`, admin, { countryId: gz }).expect(201);
    expect((await offered(p)).sort()).toEqual([gz, wb].sort());
  });

  it('the application page gets the switches as they were saved', async () => {
    await save(eg, { settings: { askGazaArrival: false, displacedHousing: false, formLanguage: 'en' } }).expect(200);
    const cfg = () => h.withOrigin(h.http().get('/api/public/apply/EG/config')).set('x-bms-client-ip', '203.0.113.10').expect(200);
    expect((await cfg()).body).toMatchObject({ formLanguage: 'en', gazaArrival: false, displacedHousing: false });
    expect((await save(eg, { settings: { formLanguage: 'fr' } }).expect(422)).body).toMatchObject({ error: 'country_setting_invalid', params: { setting: 'formLanguage' } });
  });
});

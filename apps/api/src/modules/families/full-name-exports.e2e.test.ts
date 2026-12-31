import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { completeIntake } from '../../../test/complete';
import { nameParts } from '../../../test/named';

type H = Awaited<ReturnType<typeof startHarness>>;

const AR = 'فاطمة محمود سالم أبو حسن';
const EN = 'Fatima Mahmoud Salem Abu Hasan';

/** The form asks for a name in four parts; everything that leaves the system shows it as one full name. */
describe('the full name in exports and printed documents', () => {
  let h: H;
  let gz: string;
  let worker: Session, manager: Session, finance: Session;
  let household: string, person: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => inC(r).set('Idempotency-Key', randomUUID());

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const draft = await inC(h.post('/api/intake/drafts', worker, {})).expect(201);
    const payload = completeIntake({
      familyType: 'elderly',
      units: [{ key: 'u1', headKey: 'a1', members: [{
        key: 'a1', nameArParts: nameParts(AR), nameEnParts: nameParts(EN), idNumber: '801234567',
        dob: '1950-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head',
      }] }],
      address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting', children: [],
      consent: { privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: [{ personKey: 'a1', agreed: true }] },
    }, { country: 'GZ' });
    await inC(h.put(`/api/intake/drafts/${draft.body.id}`, worker, { payload })).expect(200);
    household = (await idem(h.post(`/api/intake/drafts/${draft.body.id}/submit`, worker, {})).expect(201)).body.householdIds[0];
    await h.admin(`update households set status = 'active', ref_code = 'TP-GZ-90001' where id = $1`, [household]);
    person = (await h.admin<{ id: string }>(`select id from persons where household_id = $1`, [household]))[0]!.id;
  });
  afterAll(() => h?.stop());

  it.each([['ar', AR], ['en', EN]])('the beneficiaries file (%s)', async (lang, full) => {
    const res = await inC(h.get('/api/households.csv', manager)).set('Accept-Language', lang).expect(200);
    expect(res.text).toContain(`,${full},`);
  });

  it('the assistance statement (PDF)', async () => {
    for (const [lang, full] of [['ar', AR], ['en', EN]] as const) {
      const res = await idem(h.post('/api/reports/exports', finance, { kind: 'statement', personId: person, lang, displayTimeZone: 'Asia/Gaza' })).expect(202);
      const [x] = await h.admin<{ report_data: { personName: string } }>(`select report_data from report_exports where id = $1`, [res.body.id]);
      expect(x!.report_data.personName).toBe(full);
    }
  });

  it('the distribution sign sheet', async () => {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('FULLNAME','برنامج','Program') returning id`);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, household, p!.id]);
    const location = await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201);
    const d = await idem(h.post('/api/distributions', worker, {
      programId: p!.id, title: 'Winter cash', status: 'scheduled', date: new Date().toISOString().slice(0, 10), startTime: '09:00', endTime: '13:30', locationId: location.body.id,
      fundRule: 'sadaqah_only', fundingSource: 'pool', unit: 'household', currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
    })).expect(201);
    await idem(h.post(`/api/distributions/${d.body.id}/recipients`, worker, { ids: [household] })).expect(201);
    const sheet = await inC(h.get(`/api/distributions/${d.body.id}/sheet`, worker)).expect(200);
    expect((sheet.body.rows as Array<{ beneficiaryName: string }>).map((r) => r.beneficiaryName)).toEqual([AR]);
  });
});

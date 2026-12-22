import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

describe('program settings', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string, admin: Session, cm: Session, cw: Session, loc: string, locEg: string;
  const user = async (role: string, country = gz) => h.login(await h.newUser([[country, role]]));
  const make = async (code: string, body: Record<string, unknown> = {}) =>
    (await h.post('/api/programs', admin, { code, nameAr: `ع ${code}`, nameEn: `P ${code}`, countryIds: [gz, eg], ...body }).expect(201)).body as { id: string; labelColour: string };
  const place = async (country: string) => (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [country]))[0]!.id;
  const inC = (c: string) => ({ 'x-country-id': c });
  const get = (id: string, s: Session, c = gz) => h.get(`/api/programs/${id}/settings`, s).set(inC(c));
  const put = (id: string, s: Session, body: object, c = gz) => h.put(`/api/programs/${id}/settings`, s, body).set(inC(c));
  const base = { frequency: 'monthly', amount: null, slots: null, startMonth: null, endMonth: null, schedule: null };
  const row = async (id: string, s = admin) => (await h.get('/api/programs?limit=200', s).expect(200)).body.items.find((p: { id: string }) => p.id === id);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    admin = await user('system_admin');
    cm = await user('country_manager');
    cw = await user('case_worker');
    loc = await place(gz);
    locEg = await place(eg);
  });
  afterAll(() => h?.stop());

  it('shared settings: a colour of its own, category, each child; saved by a System Admin only', async () => {
    const a = await make('sh_a');
    const b = await make('sh_b');
    expect(a.labelColour).not.toBe(b.labelColour);
    const body = { nameEn: 'Orphan Sponsorship', category: 'sponsorship', labelColour: 'teal', aidUnit: 'person', aidKind: 'cash' };
    for (const s of [cm, cw]) {
      const no = await h.patch(`/api/programs/${a.id}`, s, body).expect(403);
      expect(no.body).toMatchObject({ error: 'permission_denied' });
    }
    expect((await h.patch(`/api/programs/${a.id}`, admin, body).expect(200)).body).toMatchObject(body);
    await h.patch(`/api/programs/${a.id}`, admin, { category: 'other' }).expect(422);
    expect((await h.patch(`/api/programs/${a.id}`, admin, { active: false }).expect(200)).body).toMatchObject({ active: false, category: 'sponsorship' });
    expect(await h.admin(`select 1 from audit_log where table_name = 'programs' and row_id = $1 and action = 'UPDATE'`, [a.id])).toHaveLength(2);
  });

  it('one country\'s settings: money in minor units, never another country\'s, read-only for a Case Worker', async () => {
    const p = await make('cs');
    const saved = await put(p.id, admin, { ...base, frequency: 'quarterly', amount: { amount: '150.50', currency: 'USD' }, slots: 260, startMonth: 1, endMonth: 12 }).expect(200);
    expect(saved.body).toEqual({ countryId: gz, frequency: 'quarterly', amount: { amount: '150.50', currency: 'USD' }, slots: 260, startMonth: 1, endMonth: 12, schedule: null });
    expect(await h.admin(`select amount_minor::text, currency from program_countries where program_id = $1 and country_id = $2`, [p.id, gz])).toEqual([{ amount_minor: '15050', currency: 'USD' }]);
    expect((await get(p.id, admin, eg).expect(200)).body).toMatchObject({ frequency: 'monthly', amount: null, slots: null });
    expect((await get(p.id, cw).expect(200)).body.slots).toBe(260);
    await put(p.id, cw, base).expect(403);
    await put(p.id, cm, base).expect(403);
    await get(p.id, cw, eg).expect(403);
    await put(p.id, admin, { ...base, amount: { amount: '0', currency: 'USD' } }).expect(422);
    // the list carries them: every country for a System Admin, the reader's own otherwise
    expect((await row(p.id)).settings).toHaveLength(2);
    expect((await row(p.id, cw)).settings).toEqual([{ countryId: gz, frequency: 'quarterly', amount: { amount: '150.50', currency: 'USD' }, slots: 260, startMonth: 1, endMonth: 12 }]);
  });

  it('the frequency and the one-time flag never disagree', async () => {
    const p = await make('ff');
    const freq = async () => (await h.admin<{ f: string }>(`select frequency as f from program_countries where program_id = $1 order by country_id = $2 desc`, [p.id, gz])).map((x) => x.f);
    const oneOff = async () => (await row(p.id)).oneOff;
    await put(p.id, admin, { ...base, frequency: 'one_time' }).expect(200);
    expect([await freq(), await oneOff()]).toEqual([['one_time', 'monthly'], false]); // Egypt still runs monthly
    await put(p.id, admin, { ...base, frequency: 'one_time' }, eg).expect(200);
    expect([await freq(), await oneOff()]).toEqual([['one_time', 'one_time'], true]);
    await put(p.id, admin, { ...base, frequency: 'yearly' }, eg).expect(200);
    expect([await freq(), await oneOff()]).toEqual([['one_time', 'yearly'], false]);
    await h.patch(`/api/programs/${p.id}`, admin, { oneOff: false }).expect(200);
    expect(await freq()).toEqual(['monthly', 'yearly']);
    await h.patch(`/api/programs/${p.id}`, admin, { oneOff: true }).expect(200);
    expect([await freq(), await oneOff()]).toEqual([['one_time', 'one_time'], true]);
  });

  it('the schedule: saved with an open location of the country, switched off by null', async () => {
    const p = await make('sc');
    const amount = { amount: '50.00', currency: 'USD' };
    const schedule = { active: true, firstMonth: 1, day: 5, onDate: null, startTime: '10:00', endTime: '13:00', locationId: loc, fundRule: 'zakat_only', lateDays: 14, daysBefore: 7, addFamilies: true };
    const ok = await h.put(`/api/programs/${p.id}/settings`, admin, { ...base, amount, schedule }).set(inC(gz)).set('accept-language', 'ar').expect(200);
    expect(ok.body.schedule).toEqual({ ...schedule, locationName: 'Hall', locationActive: true, createdMonths: [] });
    expect(await h.admin(`select title_lang from distribution_schedules where program_id = $1`, [p.id])).toEqual([{ title_lang: 'ar' }]);
    expect((await put(p.id, admin, { ...base, amount, schedule: { ...schedule, locationId: locEg } }).expect(404)).body.error).toBe('location_not_found');
    expect((await put(p.id, admin, { ...base, schedule }).expect(422)).body.error).toBe('validation_failed'); // no amount
    // a month that has its distribution is named, so the page does not promise another
    await h.admin(`select app.schedule_run((select id from distribution_schedules where program_id = $1), '2031-01-05', 'T')`, [p.id]);
    expect((await get(p.id, admin).expect(200)).body.schedule.createdMonths).toEqual(['2031-01']);
    await h.admin(`update locations set active = false where id = $1`, [loc]);
    expect((await put(p.id, admin, { ...base, amount, schedule }).expect(422)).body.message).toContain('closed');
    await put(p.id, admin, { ...base, amount, schedule: { ...schedule, active: false } }).expect(200);
    await h.admin(`update locations set active = true where id = $1`, [loc]);
    await put(p.id, admin, { ...base, amount, schedule }).expect(200);
    expect((await put(p.id, admin, { ...base, amount }).expect(200)).body.schedule.active).toBe(false);
  });

  it('a program not offered in the country says so and who can offer it', async () => {
    const p = await make('no', { countryIds: [eg] });
    const r = await get(p.id, admin).expect(404);
    expect(r.body).toMatchObject({ error: 'program_not_offered', message: expect.stringContaining('System Admin') });
    await put(p.id, admin, base).expect(404);
  });

  it('Duplicate copies settings, rules, partners and countries, never enrollments; it starts inactive with its schedule off', async () => {
    const p = await make('dup');
    await h.patch(`/api/programs/${p.id}`, admin, { category: 'housing', chooseChildren: true }).expect(200);
    await put(p.id, admin, { ...base, frequency: 'quarterly', amount: { amount: '50.00', currency: 'USD' }, slots: 9, schedule: { active: true, locationId: loc, fundRule: 'zakat_only' } }).expect(200);
    const rules = (self: string) => [{ field: 'tags', op: 'includes', value: 'orphan' }, { field: 'enrolments', op: 'does_not_include', value: self }];
    await h.put(`/api/programs/${p.id}/rules`, admin, { rules: rules(p.id) }).expect(200);
    const partner = (await h.admin<{ id: string }>(`insert into partners (name, type, country, address, contact_name, contact_email, contact_phone, status) values ('M','masjid','EG','a','c','m@example.org','1','active') returning id`))[0]!.id;
    await h.admin(`insert into program_partners (program_id, partner_id) values ($1,$2)`, [p.id, partner]);
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, hh, p.id]);

    await h.post(`/api/programs/${p.id}/duplicate`, cm).expect(403);
    const copy = (await h.post(`/api/programs/${p.id}/duplicate`, admin).expect(201)).body;
    expect(copy).toMatchObject({ code: 'dup_copy', nameEn: 'P dup (copy)', nameAr: 'ع dup (نسخة)', active: false, category: 'housing', chooseChildren: true });
    expect((await get(copy.id, admin).expect(200)).body).toMatchObject({ frequency: 'quarterly', slots: 9, amount: { amount: '50.00' }, schedule: { active: false, locationId: loc } });
    const all = (await h.get('/api/programs/rules', cw).expect(200)).body;
    expect(all.partners[copy.id]).toEqual(['M']);
    expect(all.rules[copy.id]).toEqual(rules(copy.id)); // "not enrolled in this program" means the copy
    for (const c of rules(copy.id).filter((x) => x.field === 'tags')) expect(all.tagNames[String(c.value)].nameAr).toBeTruthy();
    expect(await h.admin(`select partner_id from program_partners where program_id = $1`, [copy.id])).toEqual([{ partner_id: partner }]);
    expect(await h.admin(`select 1 from enrollments where program_id = $1`, [copy.id])).toEqual([]);
    expect((await h.post(`/api/programs/${p.id}/duplicate`, admin).expect(201)).body.code).toBe('dup_copy2');
    await h.get('/api/programs/rules', await user('view_only')).expect(403);
  });

  it('a schedule notice names the program in the reader\'s language', async () => {
    const p = await make('note');
    const u = await h.newUser([[gz, 'country_manager']]);
    await h.admin(`insert into staff_notifications (user_id, country_id, kind, payload) values ($1,$2,'schedule_blocked',$3)`, [u.id, gz, JSON.stringify({ programId: p.id, date: '2031-01-05', reason: 'location_closed' })]);
    const s = await h.login(u);
    expect((await h.get('/api/notifications', s).expect(200)).body.items[0]).toMatchObject({ kind: 'schedule_blocked', payload: { programName: 'P note', date: '2031-01-05', reason: 'location_closed' } });
    expect((await h.get('/api/notifications', s).set('accept-language', 'ar').expect(200)).body.items[0].payload.programName).toBe('ع note');
  });
});

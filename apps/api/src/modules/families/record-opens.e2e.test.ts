import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('opening a family page is recorded', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string, sick: string, healthy: string;
  let medic: { id: string }, plain: { id: string };
  let medicS: Session, plainS: Session;

  const family = async (country: string, medical: boolean) => {
    const id = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','two_parents','staff','ar') returning id`, [country]))[0]!.id;
    const person = randomUUID();
    await h.admin(`insert into persons (id, country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'head','Test Head','1980-01-01','male')`, [person, country, id]);
    if (medical) await h.admin(`insert into medical_needs (country_id, person_id, conditions, diagnosis) values ($1,$2,array['chronic'],'test diagnosis')`, [country, person]);
    return id;
  };
  const get = (s: Session, id: string) => h.get(`/api/households/${id}`, s).set('x-country-id', gz);
  const opens = (user: string) => h.admin<Row>(`select household_id, country_id from record_opens where user_id = $1`, [user]);
  const views = (user: string) => h.admin<Row>(`select context from audit_log where kind = 'business' and action = 'medical_view' and user_id = $1`, [user]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    sick = await family(gz, true);
    healthy = await family(gz, false);
    medic = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [medic.id, gz]);
    medicS = await h.login(medic as never);
    plain = await h.newUser([[gz, 'case_worker']]);
    plainS = await h.login(plain as never);
  });
  afterAll(() => h?.stop());

  it('once per hour; a family of another country, a missing one or a refused reader leaves nothing', async () => {
    await get(plainS, healthy).expect(200);
    await get(plainS, healthy).expect(200);
    expect(await opens(plain.id)).toEqual([{ household_id: healthy, country_id: gz }]);
    await get(plainS, await family(eg, false)).expect(404);
    await get(plainS, randomUUID()).expect(404);
    expect(await opens(plain.id)).toHaveLength(1);
    const finance = await h.newUser([[gz, 'finance']]);
    await get(await h.login(finance), healthy).expect(403);
    expect(await opens(finance.id)).toEqual([]);
  });

  it('medical answers on the page: one medical_view per load; none without answers or without the permission', async () => {
    expect((await get(medicS, sick).expect(200)).body.medicalNeeds).toHaveLength(1);
    await get(medicS, sick).expect(200);
    expect((await views(medic.id)).map((r) => r.context)).toEqual(Array(2).fill({ householdId: sick, countryId: gz, area: 'medical' }));
    await get(medicS, healthy).expect(200);
    expect(await views(medic.id)).toHaveLength(2);
    expect((await get(plainS, sick).expect(200)).body).not.toHaveProperty('medicalNeeds');
    expect(await views(plain.id)).toEqual([]);
  });

  it('a reader of the audit log without medical does not see the entry', async () => {
    const seen = async (s: Session) => (await h.get('/api/audit?limit=200', s).expect(200)).body.items.filter((r: Row) => r.action === 'medical_view').length;
    const cm = await h.newUser([[gz, 'country_manager']]);
    expect(await seen(await h.login(cm))).toBe(0);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [cm.id, gz]);
    expect(await seen(await h.login(cm))).toBeGreaterThan(0);
  });

  it('recording fails: the whole page still opens, with one log line without names, and medical_view is written', async () => {
    const before = (await views(medic.id)).length;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.admin(`alter table record_opens add constraint test_refuse check (user_id is null) not valid`);
    try {
      const other = await family(gz, true);
      const res = await get(medicS, other).expect(200);
      expect(res.body.members).toHaveLength(1);
      expect(res.body.medicalNeeds).toHaveLength(1);
      expect(await h.admin(`select 1 from record_opens where household_id = $1`, [other])).toEqual([]);
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('record_open'));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toEqual({ level: 'warn', event: 'families.record_open_failed', code: '23514' });
      expect(await views(medic.id)).toHaveLength(before + 1);
    } finally {
      await h.admin(`alter table record_opens drop constraint test_refuse`);
      warn.mockRestore();
    }
  });

  it('medical_view cannot be written: no medical answers are sent', async () => {
    await h.admin(`alter table audit_log add constraint test_refuse check (action <> 'medical_view') not valid`);
    try {
      const res = await get(medicS, sick);
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('test diagnosis');
      await get(plainS, sick).expect(200); // nobody else is affected
    } finally {
      await h.admin(`alter table audit_log drop constraint test_refuse`);
    }
  });
});

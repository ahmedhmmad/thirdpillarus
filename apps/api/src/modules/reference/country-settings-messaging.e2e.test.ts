import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('country messaging and public settings', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let admin: Session;
  const save = (s: Session, settings: Record<string, unknown>, country = gz) => h.patch(`/api/countries/${country}/settings`, s, { settings, reason: 'test' });
  const pub = (code: string) => h.withOrigin(h.http().get(`/api/public/apply/${code}/config`)).set('x-bms-client-ip', '203.0.113.9');
  const monthStart = () => new Date().toISOString().slice(0, 7) + '-01';

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
  });
  afterAll(() => h?.stop());

  it('a quiet hour end before the start (overnight) is accepted; equal start and end is refused quiet_hours_invalid', async () => {
    const ok = await save(admin, { quietStart: '22:00', quietEnd: '06:00' }).expect(200);
    expect(ok.body.settings).toMatchObject({ quietStart: '22:00', quietEnd: '06:00' });
    const same = await save(admin, { quietStart: '08:00', quietEnd: '08:00' }).expect(422);
    expect(same.body).toMatchObject({ error: 'quiet_hours_invalid' });
    expect(same.body.message).toMatch(/same time/);
    expect(same.body.message).toMatch(/System Admin/);
    // nothing was saved by the refusal
    const after = await h.admin<{ settings: Record<string, unknown> }>(`select settings from countries where id = $1`, [gz]);
    expect(after[0]!.settings).toMatchObject({ quietStart: '22:00', quietEnd: '06:00' });
  });

  it('changing only one end into the other is refused too (the pair is checked, not the patch)', async () => {
    await save(admin, { quietStart: '21:00', quietEnd: '07:00' }).expect(200);
    const res = await save(admin, { quietEnd: '21:00' }).expect(422);
    expect(res.body.error).toBe('quiet_hours_invalid');
  });

  it('a value that is not usable is refused naming the setting; other keys stay free-form', async () => {
    const bad = await save(admin, { quietStart: '25:00' }).expect(422);
    expect(bad.body).toMatchObject({ error: 'country_setting_invalid', params: { setting: 'quietStart' } });
    expect((await save(admin, { warnPercent: 0 })).body.params).toMatchObject({ setting: 'warnPercent' });
    await save(admin, { somethingElse: 'x' }).expect(200);
  });

  it('a budget below this month\'s spend shows a warning and is saved', async () => {
    await h.admin(`delete from messaging_budget_months where country_id = $1`, [gz]);
    await h.admin(`insert into messaging_budget_months (country_id, month, spent_micros, reserved_micros) values ($1, $2, 5000000, 1000000)`, [gz, monthStart()]);
    const low = await save(admin, { monthlyBudgetUsd: 4 }).expect(200);
    expect(low.body.settings.monthlyBudgetUsd).toBe(4);
    expect(low.body.notices).toEqual([{ code: 'budget_below_spent', params: { spentUsd: 6, budgetUsd: 4 } }]);
    const fine = await save(admin, { monthlyBudgetUsd: 50 }).expect(200);
    expect(fine.body.notices).toEqual([]);
    expect((await save(admin, { monthlyBudgetUsd: null })).body.notices).toEqual([]);
  });

  it('turning spouse cards on says it issues nothing for existing households, and issues nothing', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, ref_code) values ($1,'active','staff','ar','TP-GZ-SPOUSE') returning id`, [gz]);
    for (const role of ['head', 'spouse']) {
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$3,'1980-01-01','male')`, [gz, hh!.id, role]);
    }
    await save(admin, { spouseCards: false }).expect(200);
    const count = async () => Number((await h.admin<{ n: string }>(`select count(*) as n from digital_ids where household_id = $1`, [hh!.id]))[0]!.n);
    const before = await count();
    const on = await save(admin, { spouseCards: true }).expect(200);
    expect(on.body.notices).toEqual([{ code: 'spouse_cards_not_retroactive', params: {} }]);
    expect(await count()).toBe(before);
    // already on: no repeated notice
    expect((await save(admin, { spouseCards: true })).body.notices).toEqual([]);
  });

  it('the helpline is a country setting, saved trimmed, and the public application page reads it', async () => {
    await save(admin, { helpline: '  +970 59 000 0000  ' }).expect(200);
    // the schema trims on read; the stored text is what was typed, and the public config sends it trimmed
    await h.patch(`/api/countries/${gz}/settings`, admin, { settings: { applicationsOpen: true }, reason: 'open' }).expect(200);
    const cfg = await pub('GZ').expect(200);
    expect(cfg.body.helpline).toBe('+970 59 000 0000');
    await save(admin, { helpline: '' }).expect(200);
    expect((await pub('GZ')).body.helpline).toBeNull();
    // another country is untouched
    const egCfg = await pub('EG');
    expect(egCfg.body.helpline ?? null).toBeNull();
    void eg;
  });
});

describe('misuse alert limits of a country', () => {
  let h: H;
  let gz: string;
  let admin: Session;
  const save = (s: Session, settings: Record<string, unknown>) => h.patch(`/api/countries/${gz}/settings`, s, { settings });
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
  });
  afterAll(() => h?.stop());

  it('limits and hours save; only a System Admin changes them', async () => {
    const saved = { alertOpensPerHour: 90, alertExportsPerDay: 30, alertExportRowsPerDay: 800, alertIdsPerDay: 5, alertOffHours: 8, workStart: '07:00', workEnd: '21:30' };
    expect((await save(admin, saved).expect(200)).body.settings).toMatchObject(saved);
    await save(await h.login(await h.newUser([[gz, 'country_manager']])), { alertOpensPerHour: 9000 }).expect(403);
  });

  it('0, a fraction, text and too much are refused, naming the setting and the range', async () => {
    for (const [key, value] of [['alertOpensPerHour', 0], ['alertIdsPerDay', 1.5], ['alertOffHours', '7'], ['alertExportsPerDay', 100_001]] as const) {
      const res = await save(admin, { [key]: value }).expect(422);
      expect(res.body).toMatchObject({ error: 'alert_limit_invalid', params: { setting: key, max: '100,000' } });
    }
    expect((await save(admin, { workStart: '6' }).expect(422)).body.error).toBe('country_setting_invalid');
  });

  it('equal start and end times are refused, also when one meets the saved or default other end', async () => {
    expect((await save(admin, { workStart: '08:00', workEnd: '08:00' }).expect(422)).body.error).toBe('work_hours_invalid');
    await h.admin(`update countries set settings = '{}' where id = $1`, [gz]);
    expect((await save(admin, { workStart: '22:00' }).expect(422)).body).toMatchObject({ error: 'work_hours_invalid', message: expect.stringContaining('System Admin') });
    await save(admin, { workStart: '20:00', workEnd: '04:00' }).expect(200);
  });
});

describe('how long a country keeps data', () => {
  let h: H;
  beforeAll(async () => { h = await startHarness(); });
  afterAll(() => h?.stop());

  it('saves the periods; one out of range is refused with its range, and only a System Admin changes them', async () => {
    const gz = h.country('GZ');
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    const save = (s: Session, settings: Record<string, unknown>) => h.patch(`/api/countries/${gz}/settings`, s, { settings });
    expect((await save(admin, { purgeDeniedMonths: 24, purgeDraftDays: 30 }).expect(200)).body.settings).toMatchObject({ purgeDeniedMonths: 24, purgeDraftDays: 30 });
    for (const [key, value, min, max] of [['purgeDeniedMonths', 0, 1, 120], ['purgeDraftDays', 6, 7, 365], ['purgeDraftDays', '30', 7, 365], ['purgeDeniedMonths', 1.5, 1, 120]] as const) {
      expect((await save(admin, { [key]: value }).expect(422)).body).toMatchObject({ error: 'retention_setting_invalid', params: { setting: key, min, max } });
    }
    await save(await h.login(await h.newUser([[gz, 'country_manager']])), { purgeDraftDays: 7 }).expect(403);
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

const wealth = (cash: string, over: Record<string, string> = {}) => ({ currency: 'USD', monthlyIncome: '0', cash, gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0', ...over });
const answers = (over: Record<string, unknown> = {}) => ({ muslim: 'yes', sayyid: 'no', wealth: wealth('1000'), ...over });
const SETTINGS = {
  countryId: null,
  goldNisabGrams: '87.48',
  silverNisabGrams: '612.36',
  thresholdMetal: 'gold',
  priceSource: 'global',
  banuHashimMayReceive: false,
  reassessMonths: 12,
  childRule: 'follow_guardian',
  reason: 'Annual review',
  reference: 'Fatwa 2026/4',
};

describe('zakat settings, assessments and determinations', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let reviewer: Session;
  let worker: Session;
  let viewer: Session;
  let intakeOnly: Session;
  let manager: Session;
  let workerId: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);

  async function seedPerson(o: { role?: string; dob?: string; household?: string; country?: string; familyType?: string } = {}) {
    const country = o.country ?? gz;
    let household = o.household;
    if (!household) {
      const [hh] = await h.admin<{ id: string }>(
        `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active',$2,'staff','ar') returning id`,
        [country, o.familyType ?? 'two_parents'],
      );
      household = hh!.id;
    }
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,$5,'male') returning id`,
      [country, household, o.role ?? 'head', `P-${randomUUID().slice(0, 8)}`, o.dob ?? '1980-01-01'],
    );
    return { personId: p!.id, householdId: household };
  }
  const assess = (s: Session, personId: string, a: unknown = answers(), kind = 'intake') => inGz(h.post(`/api/persons/${personId}/assessments`, s, { answers: a, kind }));
  const history = (s: Session, personId: string) => inGz(h.get(`/api/persons/${personId}/assessments`, s));
  const postSettings = (s: Session, body: object = SETTINGS, preview = false) => h.post(`/api/zakat/settings${preview ? '?preview=true' : ''}`, s, body);
  const counts = async () => ({
    versions: Number((await h.admin<{ n: string }>(`select count(*) n from zakat_settings_versions`))[0]!.n),
    assessments: Number((await h.admin<{ n: string }>(`select count(*) n from zakat_assessments`))[0]!.n),
    determinations: Number((await h.admin<{ n: string }>(`select count(*) n from zakat_eligibility_determinations`))[0]!.n),
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    reviewer = await h.login(await h.newUser([[gz, 'sharia_reviewer']]));
    const w = await h.newUser([[gz, 'case_worker']]);
    workerId = w.id;
    worker = await h.login(w);
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    intakeOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('with no settings version', () => {
    it('stores needs_review / no_settings and computes nothing else', async () => {
      const p = await seedPerson();
      const res = await assess(worker, p.personId).expect(201);
      expect(res.body).toMatchObject({ outcome: 'needs_review', reasons: ['no_settings'], determination: { status: 'needs_review', reason: 'no_settings', validTo: null } });
      const [row] = await h.admin(`select nisab_usd_minor, net_wealth_usd_minor, settings_version_id, rate_ids from zakat_assessments where person_id = $1`, [p.personId]);
      expect(row).toEqual({ nisab_usd_minor: null, net_wealth_usd_minor: null, settings_version_id: null, rate_ids: [] });
    });

    // R4 (Task 13): a needs_review assessment opens a zakat_review item at the createReviewItem seam, once per person
    it('creates a zakat_review item for a needs_review assessment, and reuses the open one for the same person', async () => {
      const p = await seedPerson();
      const first = await assess(worker, p.personId).expect(201);
      expect(first.body.outcome).toBe('needs_review');
      const second = await assess(worker, p.personId).expect(201);
      const items = await h.admin<{ kind: string; status: string; household_id: string; person_id: string; assessment_id: string }>(
        `select kind, status, household_id, person_id, assessment_id from review_items where person_id = $1`, [p.personId]);
      expect(items).toEqual([{ kind: 'zakat_review', status: 'open', household_id: p.householdId, person_id: p.personId, assessment_id: second.body.assessmentId }]); // the reused item follows the newest assessment
    });

    it('GET settings is null before any version exists', async () => {
      const res = await h.get('/api/zakat/settings', reviewer).expect(200);
      expect(res.body).toEqual({ current: null, versions: [] });
    });
  });

  describe('permissions', () => {
    it('a Case Worker posting settings gets 403, and so does one with a per-person override granting zakat_settings (locked permission)', async () => {
      await postSettings(worker).expect(403);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'zakat_settings','grant')`, [workerId, gz]);
      await postSettings(worker).expect(403);
      await postSettings(worker, SETTINGS, true).expect(403);
      await h.admin(`delete from user_permission_overrides where user_id = $1`, [workerId]);
    });

    it('a country_manager, view_only and intake_only cannot post settings either', async () => {
      for (const s of [manager, viewer, intakeOnly]) await postSettings(s).expect(403);
    });

    it('GET settings is open to zakat_settings, zakat_assessment and zakat_review holders only', async () => {
      await h.get('/api/zakat/settings', reviewer).expect(200); // zakat_settings and zakat_review
      await h.get('/api/zakat/settings', worker).expect(200); // zakat_assessment only
      await h.get('/api/zakat/settings', manager).expect(200); // zakat_assessment and zakat_review
      await h.get('/api/zakat/settings', viewer).expect(403);
      await h.get('/api/zakat/settings', intakeOnly).expect(403);
    });

    it('assessments: POST needs zakat_assessment, GET needs zakat_assessment or zakat_review', async () => {
      const p = await seedPerson();
      await assess(reviewer, p.personId).expect(403); // zakat_review alone cannot write
      await assess(viewer, p.personId).expect(403);
      await assess(worker, p.personId).expect(201);
      await history(reviewer, p.personId).expect(200); // zakat_review alone can read
      await history(worker, p.personId).expect(200);
      await history(viewer, p.personId).expect(403);
      await history(intakeOnly, p.personId).expect(403);
    });

    it('a person of another country answers 404', async () => {
      const p = await seedPerson({ country: eg });
      await assess(worker, p.personId).expect(404);
      await history(worker, p.personId).expect(404);
    });

    it('settings for a country the Sharia Reviewer does not serve are refused', async () => {
      await postSettings(reviewer, { ...SETTINGS, countryId: eg }).expect(403);
    });
  });

  describe('settings versions', () => {
    it('refuses a body with a missing field or an invalid weight (422), and has no defaults', async () => {
      const missing: Record<string, unknown> = { ...SETTINGS };
      delete missing.childRule;
      await postSettings(reviewer, missing).expect(422);
      await postSettings(reviewer, { ...SETTINGS, goldNisabGrams: '0' }).expect(422);
      await postSettings(reviewer, { ...SETTINGS, reassessMonths: 7 }).expect(422);
    });

    it('with settings but no rates the outcome is needs_review / no_rate', async () => {
      await postSettings(reviewer).expect(201);
      const p = await seedPerson();
      const res = await assess(worker, p.personId).expect(201);
      expect(res.body).toMatchObject({ outcome: 'needs_review', reasons: ['no_rate'] });
    });

    it('with confirmed rates the same answers give eligible, valid for the reassess interval', async () => {
      await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values (current_date, 'XAU', 100, 'manual', 'confirmed'), (current_date, 'XAG', 1.5, 'manual', 'confirmed'), (current_date, 'ILS', 0.25, 'manual', 'confirmed')`);
      const p = await seedPerson();
      const res = await assess(worker, p.personId).expect(201);
      expect(res.body).toMatchObject({ outcome: 'eligible', reasons: ['below_nisab'], closeToNisab: false, determination: { status: 'eligible', expired: false } });
      const [d] = await h.admin<{ ok: boolean; sv: string | null; rates: string[]; nisab: string; net: string }>(
        `select d.valid_to = d.valid_from + interval '12 months' as ok, d.settings_version_id as sv, d.rate_ids as rates, a.nisab_usd_minor::text as nisab, a.net_wealth_usd_minor::text as net
         from zakat_eligibility_determinations d join zakat_assessments a on a.id = d.assessment_id where d.person_id = $1`,
        [p.personId],
      );
      expect(d!.ok).toBe(true);
      expect(d!.sv).not.toBeNull();
      expect(d!.rates).toHaveLength(2); // XAU and XAG; USD needs no rate
      expect([d!.nisab, d!.net]).toEqual(['874800', '100000']); // 87.48 g x 100 USD; 1000 USD
    });

    it('converts local-currency answers with the confirmed rate and stores the rate id', async () => {
      const p = await seedPerson();
      const res = await assess(worker, p.personId, answers({ wealth: wealth('40000', { currency: 'ILS' }) })).expect(201);
      expect(res.body.outcome).toBe('not_eligible_nisab'); // 40000 ILS x 0.25 = 10000 USD >= 8748
      const [a] = await h.admin<{ rates: string[] }>(`select rate_ids as rates from zakat_assessments where person_id = $1`, [p.personId]);
      expect(a!.rates).toHaveLength(3);
    });

    it('a missing currency rate gives no_rate; unsure answers are never eligible', async () => {
      const p = await seedPerson();
      expect((await assess(worker, p.personId, answers({ wealth: wealth('10', { currency: 'EGP' }) })).expect(201)).body.reasons).toEqual(['no_rate']);
      const q = await seedPerson();
      const unsure = await assess(worker, q.personId, answers({ sayyid: 'unsure' })).expect(201);
      expect(unsure.body).toMatchObject({ outcome: 'needs_review', reasons: ['unsure_answer'] });
      const r = await seedPerson();
      expect((await assess(worker, r.personId, answers({ muslim: 'unsure' })).expect(201)).body.outcome).toBe('needs_review');
      const s = await seedPerson();
      expect((await assess(worker, s.personId, answers({ wealth: null })).expect(201)).body).toMatchObject({ outcome: 'needs_review', reasons: ['wealth_missing'] });
    });

    it('Banu Hashim follows the setting; a non-Muslim is not eligible; an invalid amount is 422', async () => {
      const a = await seedPerson();
      expect((await assess(worker, a.personId, answers({ sayyid: 'yes' })).expect(201)).body.outcome).toBe('not_eligible_banu_hashim');
      const b = await seedPerson();
      expect((await assess(worker, b.personId, answers({ muslim: 'no' })).expect(201)).body.outcome).toBe('not_eligible_non_muslim');
      await assess(worker, a.personId, answers({ wealth: wealth('abc') })).expect(422);
    });

    it('a new assessment closes the open determination and opens the next', async () => {
      const p = await seedPerson();
      await assess(worker, p.personId).expect(201);
      await assess(worker, p.personId, answers({ wealth: wealth('20000') }), 'change').expect(201);
      const dets = await h.admin<{ status: string; open: boolean }>(
        `select status, valid_to > now() as open from zakat_eligibility_determinations where person_id = $1 order by valid_from`,
        [p.personId],
      );
      expect(dets.map((d) => d.status)).toEqual(['eligible', 'not_eligible_nisab']);
      expect(dets[0]!.open).toBe(false); // closed at the moment the next began
      expect(dets[1]!.open).toBe(true);
      const hist = (await history(worker, p.personId).expect(200)).body;
      expect(hist.current).toMatchObject({ status: 'not_eligible_nisab' });
      expect(hist.items.map((i: { kind: string }) => i.kind)).toEqual(['change', 'intake']);
    });

    it('an ad hoc version (reassessMonths null) leaves valid_to open; a country version wins over the global one', async () => {
      await postSettings(reviewer, { ...SETTINGS, countryId: gz, reassessMonths: null, banuHashimMayReceive: true, reason: 'Gaza ruling' }).expect(201);
      const g = (await h.get(`/api/zakat/settings?countryId=${gz}`, reviewer).expect(200)).body;
      expect(g.current).toMatchObject({ countryId: gz, reassessMonths: null, banuHashimMayReceive: true });
      expect(g.versions).toHaveLength(1);
      const global = (await h.get('/api/zakat/settings', reviewer).expect(200)).body;
      expect(global.current.countryId).toBeNull();
      const p = await seedPerson();
      const res = await assess(worker, p.personId, answers({ sayyid: 'yes' })).expect(201);
      expect(res.body).toMatchObject({ outcome: 'eligible', determination: { validTo: null } });
    });
  });

  describe('children follow the guardian', () => {
    it('a child takes the guardian outcome and is re-assessed (recheck) when the guardian changes', async () => {
      const head = await seedPerson();
      const kid = await seedPerson({ role: 'child', dob: '2015-03-03', household: head.householdId });
      await h.admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [gz, kid.personId, head.personId]);
      await assess(worker, head.personId, answers()).expect(201);
      const first = await assess(worker, kid.personId, answers({ wealth: null })).expect(201);
      expect(first.body).toMatchObject({ outcome: 'eligible', reasons: ['follows_guardian'] });

      await assess(worker, head.personId, answers({ wealth: wealth('20000') }), 'change').expect(201);
      const hist = (await history(worker, kid.personId).expect(200)).body;
      expect(hist.current).toMatchObject({ status: 'not_eligible_nisab' });
      expect(hist.items[0]).toMatchObject({ kind: 'recheck', outcome: 'not_eligible_nisab' });
    });

    it('a guardian with an unknown wealth decision passes needs_review on; unsure never reads eligible', async () => {
      const head = await seedPerson();
      const kid = await seedPerson({ role: 'child', dob: '2016-03-03', household: head.householdId });
      await h.admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'mother')`, [gz, kid.personId, head.personId]);
      await assess(worker, head.personId, answers({ muslim: 'unsure' })).expect(201);
      const res = await assess(worker, kid.personId, answers({ wealth: null })).expect(201);
      expect(res.body.outcome).toBe('needs_review');
    });

    it('a child with a relative caretaker has their own status, not the caretaker\'s', async () => {
      const head = await seedPerson({ familyType: 'kin' });
      const kid = await seedPerson({ role: 'other_child', dob: '2017-01-01', household: head.householdId });
      await assess(worker, head.personId, answers({ wealth: wealth('20000') })).expect(201);
      expect((await assess(worker, kid.personId, answers({ wealth: null })).expect(201)).body).toMatchObject({ outcome: 'eligible', reasons: ['below_nisab'] });
    });
  });

  describe('expiry', () => {
    it('a determination whose valid_to has passed reads as needs_review (expired)', async () => {
      const p = await seedPerson();
      const [a] = await h.admin<{ id: string }>(
        `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,$3::jsonb,'eligible','{below_nisab}','intake') returning id`,
        [gz, p.personId, JSON.stringify(answers())],
      );
      await h.admin(
        `insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id)
         values ($1,$2,'eligible','below_nisab', now() - interval '3 days', now() - interval '1 day', $3)`,
        [gz, p.personId, a!.id],
      );
      const hist = (await history(worker, p.personId).expect(200)).body;
      expect(hist.current).toMatchObject({ status: 'needs_review', reason: 'expired', expired: true });
    });
  });

  describe('settings preview', () => {
    it('returns counts and writes nothing', async () => {
      const low = await seedPerson();
      await assess(worker, low.personId, answers({ wealth: wealth('1000') })).expect(201); // eligible now
      const high = await seedPerson();
      await assess(worker, high.personId, answers({ wealth: wealth('20000') })).expect(201); // above nisab now
      const before = await counts();

      // the rules in force: nobody who is eligible stops being so (people assessed earlier as needs_review for no_rate may now count)
      const same = await postSettings(reviewer, { ...SETTINGS, countryId: gz, banuHashimMayReceive: true }, true).expect(201);
      expect(same.body).toMatchObject({ becomeIneligible: 0, ineligibleWithBalance: 0 });
      // a 1 g nisab (100 USD): every eligible person becomes ineligible
      const strict = (await postSettings(reviewer, { ...SETTINGS, countryId: gz, goldNisabGrams: '1', banuHashimMayReceive: true }, true).expect(201)).body;
      expect(strict.becomeIneligible).toBeGreaterThanOrEqual(1);
      expect(strict.becomeEligible).toBe(0);
      // a 1000 g nisab (100000 USD): the person above the old nisab becomes eligible
      const lax = (await postSettings(reviewer, { ...SETTINGS, countryId: gz, goldNisabGrams: '1000', banuHashimMayReceive: true }, true).expect(201)).body;
      expect(lax.becomeEligible).toBeGreaterThanOrEqual(1);
      expect(lax.becomeIneligible).toBe(0);
      expect(await counts()).toEqual(before);
    });

    it('a Case Worker cannot preview either', async () => {
      await postSettings(worker, SETTINGS, true).expect(403);
    });
  });

  describe('price source is a strict filter', () => {
    it('a local XAU rate is ignored under a global price source', async () => {
      await h.admin(`insert into rates (rate_date, currency, country_id, usd_per_unit, source, status) values (current_date, 'XAU', $1, 1000, 'manual', 'confirmed')`, [gz]);
      const p = await seedPerson();
      await assess(worker, p.personId).expect(201);
      const [a] = await h.admin<{ nisab: string }>(`select nisab_usd_minor::text as nisab from zakat_assessments where person_id = $1`, [p.personId]);
      expect(a!.nisab).toBe('874800'); // the global 100 USD/g, not the local 1000
    });

    it("'local' with no local rate for the threshold metal gives no_rate (no fallback to the global rate)", async () => {
      await postSettings(reviewer, { ...SETTINGS, countryId: gz, thresholdMetal: 'silver', priceSource: 'local', reassessMonths: null }).expect(201);
      const p = await seedPerson();
      expect((await assess(worker, p.personId).expect(201)).body).toMatchObject({ outcome: 'needs_review', reasons: ['no_rate'] });
    });

    it("'local' uses the country's own rate when it exists", async () => {
      await postSettings(reviewer, { ...SETTINGS, countryId: gz, thresholdMetal: 'gold', priceSource: 'local', reassessMonths: null }).expect(201);
      const p = await seedPerson();
      await assess(worker, p.personId).expect(201);
      const [a] = await h.admin<{ nisab: string }>(`select nisab_usd_minor::text as nisab from zakat_assessments where person_id = $1`, [p.personId]);
      expect(a!.nisab).toBe('8748000'); // 87.48 g x 1000 USD
    });
  });

  describe('recheck reads the newest answers of the child', () => {
    it("re-assesses a child from the answers of their latest assessment, not an older one", async () => {
      const head = await seedPerson();
      const kid = await seedPerson({ role: 'child', dob: '2015-03-03', household: head.householdId });
      await h.admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [gz, kid.personId, head.personId]);
      await assess(worker, head.personId, answers({ wealth: wealth('10') })).expect(201);
      await assess(worker, kid.personId, answers({ wealth: null })).expect(201);
      await assess(worker, kid.personId, answers({ wealth: wealth('900000') }), 'correction').expect(201); // the child's own wealth is now far above the nisab
      await assess(worker, head.personId, answers({ muslim: 'no' }), 'change').expect(201); // the guardian's determination changes: recheck
      const hist = (await history(worker, kid.personId).expect(200)).body;
      expect(hist.items[0]).toMatchObject({ kind: 'recheck', outcome: 'not_eligible_nisab', reasons: ['own_wealth_above_nisab'] });
      expect(hist.items[0].answers.wealth.cash).toBe('900000');
    });
  });
});

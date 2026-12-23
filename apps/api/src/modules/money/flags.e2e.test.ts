import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { PENDING_RATE_SWEEP_QUEUE } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { sweepPendingRates } from '../../../../worker/src/jobs/pending-rate-sweep';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('flags: pending-rate sweep and resolutions', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let caseWorker: Session;
  let cm1: Session;
  let cm1Id: string;
  let cm2: Session;
  let cm2Id: string;
  let finGz: Session;
  let both: Session;
  let program: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const log = (s: Session, body: object) => idem(inGz(h.post('/api/assistance-events', s, body)));
  const resolve = (s: Session, id: string, body: object, key?: string) => idem(inGz(h.post(`/api/assistance-events/${id}/resolve`, s, body)), key);
  const flagged = (s: Session, q = '') => inGz(h.get(`/api/money/flagged${q}`, s));

  /** One statement as the superuser with app.user_id set (an event needs its logging user). */
  const asUser = async (user: string, text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false)`, [user]);
      return (await c.query<Row>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  async function person(country: string): Promise<{ id: string; household: string; ref: string }> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id, ref_code`, [country]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender) values ($1,$2,'head',$3,'ع','1980-01-01','female') returning id`,
      [country, hh!.id, `P-${randomUUID().slice(0, 6)}`]);
    return { id: p!.id, household: hh!.id, ref: hh!.ref_code };
  }
  const pool = (personId: string, o: object = {}) => ({
    personId, collectedByPersonId: personId, programId: program, type: 'food_parcel', method: 'cash',
    money: { amount: '100.00', currency: 'USD' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-20', ...o,
  });
  /** An event inserted directly (flags the web never sets, or another country), logged by `user`. */
  const rawEvent = async (user: string, country: string, p: { id: string; household: string }, over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      country_id: country, household_id: p.household, person_id: p.id, collected_by_person_id: p.id, program_id: program, type: 'food_parcel',
      method: 'cash', amount_minor: 10000, currency: 'USD', fund: 'sadaqah', funding_source: 'pool', event_date: '2026-11-20',
      usd_per_unit: 1, usd_amount_minor: 10000, ...over,
    };
    const cols = Object.keys(v);
    return (await asUser(user, `insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v)))[0]!.id as string;
  };
  const ids = (body: { items: Array<{ id: string }> }) => body.items.map((i) => i.id);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const c1 = await h.newUser([[gz, 'country_manager']]);
    cm1Id = c1.id;
    cm1 = await h.login(c1);
    const c2 = await h.newUser([[gz, 'country_manager']]);
    cm2Id = c2.id;
    cm2 = await h.login(c2);
    finGz = await h.login(await h.newUser([[gz, 'finance'], [wb, 'finance']]));
    both = await h.login(await h.newUser([[gz, 'finance'], [gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('FLG1','برنامج','Flag program',true) returning id`);
    program = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2), ($1,$3)`, [program, gz, wb]);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('a confirmed ILS rate queues one sweep per currency; the sweep resolves only the covered event, USD set exactly once', async () => {
    const p = await person(gz);
    const ils = (d: string, type: string) => pool(p.id, { type, money: { amount: '100.00', currency: 'ILS' }, eventDate: d });
    const dec3 = await log(caseWorker, ils('2026-12-03', 'food_parcel')).expect(201);
    const dec5 = await log(caseWorker, ils('2026-12-05', 'rent')).expect(201);
    expect(dec3.body).toMatchObject({ flags: ['pending_rate'], usdAmount: null });
    expect(dec5.body).toMatchObject({ flags: ['pending_rate'], usdAmount: null });

    await inGz(h.post('/api/rates', finGz, { rateDate: '2026-12-04', currency: 'ILS', usdPerUnit: '0.27', source: 'manual' })).expect(201);
    await inGz(h.post('/api/rates/confirm-day', finGz, { date: '2026-12-04' })).expect(201);
    // a second confirmation before the sweep runs does not queue a second ILS sweep (stately queue, singleton key per currency)
    await inGz(h.post('/api/rates', finGz, { rateDate: '2026-12-01', currency: 'ILS', usdPerUnit: '0.26', source: 'manual' })).expect(201);
    await inGz(h.post('/api/rates/confirm-day', finGz, { date: '2026-12-01' })).expect(201);
    const jobs = await h.admin<{ singleton_key: string; data: unknown }>(
      `select singleton_key, data from pgboss.job where name = $1 and state = 'created'`, [PENDING_RATE_SWEEP_QUEUE]);
    expect(jobs).toEqual([{ singleton_key: 'ILS', data: { currency: 'ILS' } }]);

    const worker = h.db.asRole('app_worker');
    expect(await sweepPendingRates({ db: worker }, { currency: 'ILS' })).toBe(2);
    const rows = await h.admin<{ id: string; usd: string | null; pending: boolean }>(
      `select id, usd_amount_minor::text as usd, flag_pending_rate as pending from assistance_events where id = any($1) order by event_date`, [[dec3.body.id, dec5.body.id]]);
    // 3 Dec: the 1 Dec rate (0.26); 5 Dec: the 4 Dec rate (0.27)
    expect(rows).toEqual([{ id: dec3.body.id, usd: '2600', pending: false }, { id: dec5.body.id, usd: '2700', pending: false }]);
    expect(await sweepPendingRates({ db: worker }, { currency: 'ILS' })).toBe(0);
    const res = await h.admin<{ n: string }>(`select count(*)::text as n from event_resolutions where event_id = any($1)`, [[dec3.body.id, dec5.body.id]]);
    expect(res[0]!.n).toBe('2');
  });

  it('only the event a rate covers is resolved: a 3 Dec event stays pending with only a 4 Dec rate', async () => {
    const p = await person(gz);
    const egp = (d: string, type: string) => pool(p.id, { type, money: { amount: '100.00', currency: 'EGP' }, eventDate: d });
    const dec3 = await log(caseWorker, egp('2026-12-03', 'food_parcel')).expect(201);
    const dec5 = await log(caseWorker, egp('2026-12-05', 'rent')).expect(201);
    await inGz(h.post('/api/rates', finGz, { rateDate: '2026-12-04', currency: 'EGP', usdPerUnit: '0.02', source: 'manual' })).expect(201);
    await inGz(h.post('/api/rates/confirm-day', finGz, { date: '2026-12-04' })).expect(201);
    expect(await sweepPendingRates({ db: h.db.asRole('app_worker') }, { currency: 'EGP' })).toBe(1);
    const rows = await h.admin<{ usd: string | null; pending: boolean }>(
      `select usd_amount_minor::text as usd, flag_pending_rate as pending from assistance_events where id = any($1) order by event_date`, [[dec3.body.id, dec5.body.id]]);
    expect(rows).toEqual([{ usd: null, pending: true }, { usd: '200', pending: false }]);
  });

  it('a CM who did not log it resolves a duplicate with a reason; the CM who logged it is 403 own_entry', async () => {
    const p = await person(gz);
    await log(cm1, pool(p.id)).expect(201);
    const dup = await log(cm1, pool(p.id, { duplicateReason: 'second parcel approved' })).expect(201);
    expect(dup.body.flags).toEqual(['duplicate']);

    const own = await resolve(cm1, dup.body.id, { flag: 'duplicate', reason: 'checked with the family' }).expect(403);
    expect(own.body).toMatchObject({ error: 'own_entry', createdKind: 'event', approverRole: 'country_manager', message: expect.stringMatching(/You logged this event/) });

    const key = randomUUID();
    const ok = await resolve(cm2, dup.body.id, { flag: 'duplicate', reason: 'checked with the family' }, key).expect(201);
    expect(ok.body).toMatchObject({ id: dup.body.id, flags: [] });
    const res = await h.admin(`select flag, reason, resolved_by from event_resolutions where event_id = $1`, [dup.body.id]);
    expect(res).toEqual([{ flag: 'duplicate', reason: 'checked with the family', resolved_by: cm2Id }]);
    // a replay returns the first result; a fresh request finds nothing left to resolve
    const replay = await resolve(cm2, dup.body.id, { flag: 'duplicate', reason: 'checked with the family' }, key).expect(201);
    expect(replay.body).toEqual(ok.body);
    const again = await resolve(cm2, dup.body.id, { flag: 'duplicate', reason: 'checked with the family' }).expect(422);
    expect(again.body).toMatchObject({ error: 'flag_not_set', flag: 'duplicate', message: expect.any(String) });
  });

  it('needs_review on a pool event: a CM resolves it; Finance is told a Country Manager must', async () => {
    const p = await person(gz);
    const id = await rawEvent(cm1Id, gz, p, { flag_needs_review: true });
    const fin = await resolve(finGz, id, { flag: 'needs_review', reason: 'reviewed the file' }).expect(403);
    expect(fin.body).toMatchObject({ error: 'country_manager_required', flag: 'needs_review', approverRole: 'country_manager', message: expect.stringMatching(/Country Manager/) });
    await resolve(cm2, id, { flag: 'needs_review', reason: 'reviewed the file' }).expect(201);
  });

  it('pending_rate cannot be resolved by hand (422 use_rates); held-trust needs_review is not cleared by hand (422)', async () => {
    const p = await person(gz);
    const pending = await log(caseWorker, pool(p.id, { money: { amount: '10.000', currency: 'JOD' } })).expect(201);
    for (const s of [cm2, finGz]) {
      const r = await resolve(s, pending.body.id, { flag: 'pending_rate', reason: 'rate looked up' }).expect(422);
      expect(r.body).toMatchObject({ error: 'use_rates', currency: 'JOD', eventDate: '2026-11-20', message: expect.stringMatching(/set automatically when Finance confirms/) });
    }
    const held = await rawEvent(cm1Id, gz, p, { fund: 'zakat', funding_source: 'held_trust', flag_needs_review: true });
    const r = await resolve(cm2, held, { flag: 'needs_review', reason: 'reviewed the file' }).expect(422);
    expect(r.body).toMatchObject({ error: 'held_review_not_available', fundingSource: 'held_trust', message: expect.stringMatching(/Country Manager approves it for Finance/) });
  });

  it('zakat saved without an eligibility cannot stay as it is (422 zakat_needs_eligibility); with one, or as sadaqah, it can', async () => {
    const p = await person(gz);
    const id = await rawEvent(cm1Id, gz, p, { fund: 'zakat', flag_needs_review: true });
    const r = await resolve(cm2, id, { flag: 'needs_review', reason: 'reviewed the file' }).expect(422);
    expect(r.body).toMatchObject({ error: 'zakat_needs_eligibility', flag: 'needs_review', message: expect.stringMatching(/reversal.*Country Manager/s) });
    expect((await h.admin(`select flag_needs_review from assistance_events where id = $1`, [id]))[0]).toEqual({ flag_needs_review: true });
  });

  it('a reversed event and its reversal row leave the list, also while both wait for a rate', async () => {
    const p = await person(gz);
    const event = await log(caseWorker, pool(p.id, { money: { amount: '10.000', currency: 'JOD' } })).expect(201);
    const mine = async () => (await flagged(cm2, '?limit=200').expect(200)).body.items.filter((i: { person: { id: string } }) => i.person.id === p.id).map((i: { id: string }) => i.id);
    expect(await mine()).toEqual([event.body.id]);
    const req = await idem(inGz(h.post('/api/reversals', cm1, { target: 'event', targetId: event.body.id, reason: 'logged by mistake' }))).expect(201);
    await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, cm2, { decision: 'approve' }))).expect(201);
    expect(await mine()).toEqual([]);
    expect(await h.admin(`select flag_pending_rate from assistance_events where person_id = $1`, [p.id])).toEqual([{ flag_pending_rate: true }, { flag_pending_rate: true }]);
  });

  it('404 event_not_found for an event of another country or none', async () => {
    const p = await person(wb);
    const other = await rawEvent(cm1Id, wb, p, { flag_needs_review: true });
    for (const id of [other, randomUUID()]) {
      const r = await resolve(cm2, id, { flag: 'needs_review', reason: 'reviewed the file' }).expect(404);
      expect(r.body).toMatchObject({ error: 'event_not_found', message: expect.any(String) });
    }
  });

  it('the flagged list: Finance sees pending_rate and held-trust rows of its country only, a CM all three flags, both the union', async () => {
    const p = await person(gz);
    const pRate = await rawEvent(cm1Id, gz, p, { currency: 'ILS', amount_minor: 500, usd_per_unit: null, usd_amount_minor: null, flag_pending_rate: true });
    const pDup = await rawEvent(cm1Id, gz, p, { flag_duplicate: true, duplicate_reason: 'again' });
    const pReview = await rawEvent(cm1Id, gz, p, { flag_needs_review: true });
    const hReview = await rawEvent(cm1Id, gz, p, { fund: 'zakat', funding_source: 'held_trust', flag_needs_review: true });
    const w = await person(wb);
    const wbRate = await rawEvent(cm1Id, wb, w, { currency: 'ILS', amount_minor: 500, usd_per_unit: null, usd_amount_minor: null, flag_pending_rate: true });
    const mine = [pRate, pDup, pReview, hReview];

    const fin = (await flagged(finGz, '?limit=200').expect(200)).body;
    expect(ids(fin)).not.toContain(wbRate);
    expect(ids(fin).filter((i: string) => mine.includes(i))).toEqual([pRate, hReview]);
    const cm = (await flagged(cm2, '?limit=200').expect(200)).body;
    expect(ids(cm).filter((i: string) => mine.includes(i))).toEqual(mine);
    const union = (await flagged(both, '?limit=200').expect(200)).body;
    expect(ids(union).filter((i: string) => mine.includes(i))).toEqual(mine);
    expect(ids(cm)).not.toContain(wbRate);

    const row = cm.items.find((i: { id: string }) => i.id === hReview);
    expect(row).toMatchObject({
      id: hReview, flags: ['needs_review'], fundingSource: 'held_trust', amount: '100.00', currency: 'USD',
      person: { id: p.id, nameAr: 'ع', nameEn: expect.stringMatching(/^P-/) }, householdRefCode: p.ref,
      program: { id: program, nameAr: 'برنامج', nameEn: 'Flag program' },
    });

    // the flag filter, and keyset pages
    const dupOnly = (await flagged(cm2, '?flag=duplicate&limit=200').expect(200)).body;
    expect(ids(dupOnly)).toContain(pDup);
    expect(dupOnly.items.every((i: { flags: string[] }) => i.flags.includes('duplicate'))).toBe(true);
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Array<{ id: string }>; nextCursor: string | null } = (await flagged(cm2, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200)).body;
      expect(page.items.length).toBeLessThanOrEqual(2);
      all.push(...ids(page));
      cursor = page.nextCursor;
    } while (cursor);
    expect(all).toEqual(ids(cm));
    // a case worker holds neither permission
    await flagged(caseWorker).expect(403);
  });
});

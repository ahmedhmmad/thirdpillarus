import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * What an approved family matches and is not in (owner's decision, 2026-12-22): the first night records it without a word, the yearly
 * review shows it, the backlog lists it per country, and Program fit is where staff put it forward or say "Not now".
 */
describe('program matches of approved families', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let workerId: string;
  let mgr: Session;
  let mgrId: string;
  let viewer: Session;
  let finance: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const ANYONE = [{ field: 'memberCount', op: 'more_than', value: 0 }];
  const program = async (o: { rules?: object[] | null; active?: boolean; country?: string; cash?: boolean; oneOff?: boolean; children?: boolean } = {}) => {
    const code = `b_${randomUUID().slice(0, 8)}`;
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, active, extra_cash_details, one_off, choose_children) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [code, `ب ${code}`, `P ${code}`, o.active ?? true, o.cash ?? false, o.oneOff ?? false, o.children ?? false]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, o.country ?? gz]);
    if (o.rules !== null) await h.admin(`insert into program_rules (program_id, rules) values ($1,$2::jsonb)`, [p!.id, JSON.stringify(o.rules ?? ANYONE)]);
    return p!.id;
  };
  let seq = 0;
  /** An approved family, and the matches the nightly job has recorded for it. */
  const family = async (known: string[], o: { status?: string; createdBy?: string } = {}) => {
    seq += 1;
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, intake_source, preferred_language, created_by, address, ref_code) values ($1,$2,'staff','ar',$3,'{"governorate":"Gaza"}',$4) returning id`,
      [gz, o.status ?? 'active', o.createdBy ?? workerId, `GZ-9${String(seq).padStart(5, '0')}`]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob) values ($1,$2,'head',$3,'فاطمة','1980-01-01')`, [gz, x!.id, `Fatima ${seq}`]);
    for (const p of known) await h.admin(`insert into program_suggestions (household_id, program_id, country_id, status, facts_hash) values ($1,$2,$3,'known','x')`, [x!.id, p, gz]);
    return x!.id;
  };
  const openItem = async (hh: string, p: string) => (await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id, program_id) values ($1,'program_suggestion',$2,$3) returning id`, [gz, hh, p]))[0]!.id;
  const items = async (hh: string) => h.admin<{ id: string; program_id: string }>(`select id, program_id from review_items where household_id = $1 and kind = 'program_suggestion' and status = 'open'`, [hh]);
  const backlog = async (qs = '', s = worker) => (await inGz(h.get(`/api/program-backlog${qs}`, s)).expect(200)).body as Row;
  const listed = async (hh: string, s = worker) => ((await backlog('?limit=200', s)).items as Row[]).find((f) => f.householdId === hh)?.programs.map((p: Row) => p.id) ?? null;
  const fitPath = (hh: string) => `/api/households/${hh}/program-fit`;
  const fit = async (hh: string, s = worker) => (await inGz(h.get(fitPath(hh), s)).expect(200)).body as Row;
  const save = (hh: string, decisions: object[], s = worker) => inGz(h.put(fitPath(hh), s, { decisions }));
  const decide = (s: Session, id: string, body: object) => inGz(h.post(`/api/review/${id}/suggestion`, s, body)).set('Idempotency-Key', randomUUID());

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const w = await h.newUser([[gz, 'case_worker']]);
    workerId = w.id;
    worker = await h.login(w);
    const m = await h.newUser([[gz, 'country_manager']]);
    mgrId = m.id;
    mgr = await h.login(m);
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
  });
  afterAll(() => h?.stop());
  // a program without rules is open to every approved family, so one left on would show up in the next test
  afterEach(() => h.admin(`update programs p set active = false where p.code like 'b\\_%' and not exists (select 1 from program_rules r where r.program_id = p.id and jsonb_array_length(r.rules) > 0)`));

  describe('the backlog', () => {
    it('lists each approved family once with every program it matches, and says which already wait in Needs review', async () => {
      const [a, b] = [await program(), await program()];
      const hh = await family([a, b]);
      await openItem(hh, b);
      const row = ((await backlog('?limit=200')).items as Row[]).find((f) => f.householdId === hh)!;
      expect(row).toMatchObject({ refCode: expect.stringMatching(/^GZ-9/), head: { nameEn: expect.stringMatching(/^Fatima/), nameAr: 'فاطمة' }, people: 1 });
      expect(row.programs.map((p: Row) => [p.id, p.inReview]).sort()).toEqual([[a, false], [b, true]].sort());
      expect(row.programs[0]).toEqual({ id: expect.any(String), nameEn: expect.stringMatching(/^P b_/), nameAr: expect.stringMatching(/^ب b_/), inReview: expect.any(Boolean) });
    });

    it('never a program the family is in, waits for, was told "Not now" for or was denied', async () => {
      const p = await program();
      const [enrolled, waiting, notNow, denied, open] = [await family([p]), await family([p]), await family([p]), await family([p]), await family([p])];
      await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$4,'active'), ($1,$3,$4,'waiting_list')`, [gz, enrolled, waiting, p]);
      await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, reason) values ($1,$2,$3,'not_now','no_funding')`, [notNow, p, gz]);
      await h.admin(`update program_suggestions set status = 'denied' where household_id = $1`, [denied]);
      expect(await Promise.all([enrolled, waiting, notNow, denied, open].map((hh) => listed(hh)))).toEqual([null, null, null, null, [p]]);
    });

    it('leaves out families that are not approved, and programs that are off, elsewhere, without rules or with medical rules', async () => {
      const p = await program();
      const pending = await family([p], { status: 'pending_review' });
      const left = await family([p], { status: 'inactive' });
      const other = await family([await program({ active: false }), await program({ country: eg }), await program({ rules: null }), await program({ rules: [] }), await program({ rules: [...ANYONE, { field: 'anyCondition', op: 'is', value: true }] })]);
      expect(await Promise.all([pending, left, other].map((hh) => listed(hh)))).toEqual([null, null, null]);
    });

    it('counts families per program, filters by one, and pages without losing or repeating a family', async () => {
      const [p, q] = [await program(), await program()];
      const ids = [await family([p]), await family([p, q]), await family([p])];
      const all = await backlog('?limit=200');
      const count = (id: string) => all.programs.find((x: Row) => x.id === id)?.families;
      expect([count(p), count(q)]).toEqual([3, 1]);
      expect(all.families).toBe(all.items.length);
      const seen: string[] = [];
      let cursor = '';
      do {
        const page = await backlog(`?program=${p}&limit=2${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
        expect(page.families).toBe(all.families); // the whole list; the filtered number is the program's own
        seen.push(...page.items.map((f: Row) => f.householdId));
        cursor = page.nextCursor ?? '';
      } while (cursor);
      expect(seen).toEqual(ids);
      // filtered by one program, a family still shows everything it matches
      expect((await backlog(`?program=${q}`)).items[0].programs).toHaveLength(2);
      await inGz(h.get('/api/program-backlog?program=nope', worker)).expect(422);
    });

    it('is for those who see beneficiaries, one country at a time', async () => {
      const hh = await family([await program()]);
      expect(await listed(hh, viewer)).toHaveLength(1);
      expect((await inGz(h.get('/api/program-backlog', finance)).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'beneficiaries' });
      const egWorker = await h.login(await h.newUser([[eg, 'case_worker']]));
      expect((await h.get('/api/program-backlog', egWorker).set('x-country-id', eg).expect(200)).body).toEqual({ items: [], nextCursor: null, families: 0, programs: [] });
      await inGz(h.get('/api/program-backlog', egWorker)).expect(403);
    });

    it('adds nothing to Needs review and tells nobody', async () => {
      const counts = async () => (await inGz(h.get('/api/review/counts', mgr)).expect(200)).body;
      const before = await counts();
      const hh = await family([await program()]);
      expect(await listed(hh)).toHaveLength(1);
      expect(await counts()).toEqual(before);
      expect(await items(hh)).toEqual([]);
      expect(await h.admin(`select 1 from outbox_messages where household_id = $1`, [hh])).toEqual([]);
    });
  });

  it('the yearly review shows every current match, the quiet ones too, and never one the family is in, waits for, was told "Not now" for or was denied', async () => {
    const [quiet, open, enrolled, waiting, notNow, denied] = [await program(), await program(), await program(), await program(), await program(), await program()];
    const [hh, none] = [await family([quiet, open, enrolled, waiting, notNow, denied]), await family([])];
    await openItem(hh, open);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'waiting_list')`, [gz, hh, waiting]);
    await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, reason) values ($1,$2,$3,'not_now','no_funding')`, [hh, notNow, gz]);
    await h.admin(`update program_suggestions set status = 'denied' where household_id = $1 and program_id = $2`, [hh, denied]);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, hh, enrolled]);
    await h.admin(`insert into review_items (country_id, kind, household_id) values ($1,'outside_aid',$2), ($1,'outside_aid',$3)`, [gz, hh, none]);
    const rows = (await inGz(h.get('/api/review?view=open&limit=200', worker)).expect(200)).body.items as Row[];
    const yearly = (id: string) => rows.find((i) => i.kind === 'outside_aid' && i.household.id === id)!;
    expect(yearly(hh).programMatches.map((p: Row) => [p.id, p.inReview]).sort()).toEqual([[quiet, false], [open, true]].sort());
    expect(yearly(none).programMatches).toEqual([]);
    expect(rows.find((i) => i.kind === 'program_suggestion' && i.household.id === hh)!.programMatches).toBeNull();
  });

  describe('Program fit of an approved family', () => {
    it('Confirm puts a quiet match forward: one item in Needs review, decided by someone else', async () => {
      const p = await program();
      const hh = await family([p], { createdBy: mgrId });
      expect(await fit(hh)).toMatchObject({ decidable: [p], openSuggestions: [] });
      const r = await save(hh, [{ programId: p, decision: 'confirm' }], mgr).expect(200);
      expect(r.body).toMatchObject({ decidable: [], openSuggestions: [p] });
      const [item, ...rest] = await items(hh);
      expect([item!.program_id, rest]).toEqual([p, []]);
      // it stays on the backlog, marked, until it is decided; and whoever registered the family does not decide it
      expect(((await backlog('?limit=200')).items as Row[]).find((f) => f.householdId === hh)!.programs).toMatchObject([{ id: p, inReview: true }]);
      expect((await decide(mgr, item!.id, { decision: 'approve' }).expect(403)).body.error).toBe('own_intake');
      const second = await h.login(await h.newUser([[gz, 'country_manager']]));
      await decide(second, item!.id, { decision: 'approve' }).expect(201);
      expect(await listed(hh)).toBeNull();
      // the page no longer suggests what the family is in: it says so
      const after = await fit(hh);
      expect(after.programs.find((x: Row) => x.programId === p)).toMatchObject({ enrolment: 'active' });
      expect(after).toMatchObject({ decidable: [], openSuggestions: [] });
    });

    it('"Not now" takes the program off the list with its reason, and nothing reaches Needs review; only staff can change their mind', async () => {
      const [p, q] = [await program(), await program()];
      const hh = await family([p, q]);
      await save(hh, [{ programId: p, decision: 'not_now', reason: 'family_declined' }]).expect(200);
      expect(await listed(hh)).toEqual([q]);
      expect(await items(hh)).toEqual([]);
      const f = await fit(hh);
      expect(f.programs.find((x: Row) => x.programId === p)).toMatchObject({ decision: { decision: 'not_now', reason: 'family_declined' } });
      // a mistake, or new funding: it is never suggested again, but staff can still put it forward from here
      expect(f.decidable.sort()).toEqual([p, q].sort());
      await save(hh, [{ programId: p, decision: 'confirm' }]).expect(200);
      expect((await items(hh)).map((i) => i.program_id)).toEqual([p]);
    });

    it('taking "Not now" back without another answer leaves the program open again', async () => {
      const [p, q] = [await program(), await program()];
      const hh = await family([p, q]);
      await save(hh, [{ programId: p, decision: 'not_now', reason: 'no_funding' }, { programId: q, decision: 'not_now', reason: 'criteria' }]).expect(200);
      expect(await listed(hh)).toBeNull();
      const f = (await save(hh, [{ programId: q, decision: 'not_now', reason: 'criteria' }]).expect(200)).body as Row;
      expect(f.programs.find((x: Row) => x.programId === p)).toMatchObject({ decision: null });
      expect(await listed(hh)).toEqual([p]);
      expect(await items(hh)).toEqual([]);
    });

    it('asks for the cash details, refuses the waiting list and any program the family does not match', async () => {
      const [cash, off] = [await program({ cash: true }), await program()];
      const hh = await family([cash]);
      expect((await save(hh, [{ programId: cash, decision: 'confirm' }]).expect(400)).body.error).toBe('program_fit_cash_details');
      expect((await save(hh, [{ programId: cash, decision: 'waitlist' }]).expect(409)).body.error).toBe('program_fit_not_open');
      expect((await save(hh, [{ programId: off, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
      expect(await items(hh)).toEqual([]);
      await save(hh, [{ programId: cash, decision: 'confirm', extra: { purpose: 'Rent', amount: '150' } }]).expect(200);
      const [item] = await items(hh);
      await decide(mgr, item!.id, { decision: 'approve' }).expect(201);
    });

    it('a program without a rule is put forward by staff, and an approver decides; it is never a match', async () => {
      const p = await program({ rules: null });
      const hh = await family([]);
      expect((await fit(hh)).decidable).toContain(p);
      expect(await listed(hh)).toBeNull();
      expect((await save(hh, [{ programId: p, decision: 'waitlist' }]).expect(409)).body.error).toBe('program_fit_not_open');
      const r = await save(hh, [{ programId: p, decision: 'confirm' }]).expect(200);
      expect(r.body.openSuggestions).toEqual([p]);
      expect(r.body.decidable).not.toContain(p);
      const [item, ...rest] = await items(hh);
      expect([item!.program_id, rest]).toEqual([p, []]);
      expect(await h.admin(`select 1 from enrollments where household_id = $1`, [hh])).toEqual([]);
      await decide(mgr, item!.id, { decision: 'approve' }).expect(201);
      expect(await h.admin(`select program_id, status from enrollments where household_id = $1`, [hh])).toEqual([{ program_id: p, status: 'active' }]);
      // the family is in it: nothing left to answer, until its place ends
      expect((await fit(hh)).decidable).not.toContain(p);
      expect((await save(hh, [{ programId: p, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
      await h.admin(`update enrollments set status = 'ended' where household_id = $1`, [hh]);
      expect((await fit(hh)).decidable).toContain(p);
    });

    it('a program without a rule that an approver denied can be put forward again: no nightly check would bring it back', async () => {
      const p = await program({ rules: null });
      const hh = await family([]);
      await save(hh, [{ programId: p, decision: 'confirm' }]).expect(200);
      await decide(mgr, (await items(hh))[0]!.id, { decision: 'deny', reason: 'no_funding' }).expect(201);
      await save(hh, [{ programId: p, decision: 'confirm' }]).expect(200);
      expect((await fit(hh)).openSuggestions).toEqual([p]);
    });

    it('a program without a rule still asks for what it needs, and a one-time one takes the family on its distribution instead', async () => {
      const [kids, once] = [await program({ rules: null, children: true }), await program({ rules: null, oneOff: true })];
      const hh = await family([]);
      const f = await fit(hh);
      expect(f.decidable).toContain(kids);
      expect(f.decidable).not.toContain(once);
      expect((await save(hh, [{ programId: kids, decision: 'confirm' }]).expect(400)).body.error).toBe('program_fit_children');
      expect((await save(hh, [{ programId: once, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
      expect(await items(hh)).toEqual([]);
    });

    it('a recorded match the family no longer meets today is not offered', async () => {
      const p = await program({ rules: [{ field: 'memberCount', op: 'more_than', value: 3 }] });
      const hh = await family([p]);
      expect((await fit(hh)).decidable).toEqual([]);
      // approved, so the refusal is about this program, never about undoing the family's approval
      expect((await save(hh, [{ programId: p, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
    });

    it('a decision from before a place that has ended is history: the match starts open, and saving another leaves it alone', async () => {
      const [p, q] = [await program(), await program()];
      const hh = await family([p, q]);
      await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, submitted_at) values ($1,$2,$3,'confirm', now())`, [hh, p, gz]);
      await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'ended')`, [gz, hh, p]);
      const f = await fit(hh);
      expect(f.decidable.sort()).toEqual([p, q].sort());
      expect(f.programs.find((x: Row) => x.programId === p)).toMatchObject({ decision: null, enrolment: null });
      await save(hh, [{ programId: q, decision: 'confirm' }]).expect(200);
      expect((await items(hh)).map((i) => i.program_id)).toEqual([q]);
      expect(await h.admin(`select submitted_at is not null as sent from program_fit_decisions where household_id = $1 and program_id = $2`, [hh, p])).toEqual([{ sent: true }]);
    });

    it('a reader sees the page and changes nothing', async () => {
      const p = await program();
      const hh = await family([p]);
      expect((await fit(hh, viewer)).decidable).toEqual([p]);
      expect((await save(hh, [{ programId: p, decision: 'confirm' }], viewer).expect(403)).body.error).toBe('permission_denied');
    });
  });
});

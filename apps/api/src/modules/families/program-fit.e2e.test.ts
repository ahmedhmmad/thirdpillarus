import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Prog = { programId: string; strength: string; addedByHand: boolean; reasons: Array<{ textEn: string; met: unknown }>; decision: unknown };
const MEETING = { date: '2026-12-11', method: 'in_person' };

describe('program fit', () => {
  let h: H;
  let gz: string;
  let worker: Session; // case worker: intake
  let workerId: string;
  let mgr: Session; // country manager: approves
  let viewer: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const getFit = (hh: string, s: Session = worker) => inGz(h.get(`/api/households/${hh}/program-fit`, s));
  const save = (hh: string, decisions: object[], s: Session = worker) => inGz(h.put(`/api/households/${hh}/program-fit`, s, { decisions }));
  const submit = (hh: string, s: Session = worker) => inGz(h.post(`/api/households/${hh}/program-fit/submit`, s, {}));

  /** A program active in Gaza with these household rules (null: no rules row). */
  const program = async (rules: object[] | null, settings: { chooseChildren?: boolean; extraCashDetails?: boolean } = {}) => {
    const code = `p_${randomUUID().slice(0, 8)}`;
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, choose_children, extra_cash_details) values ($1, $2, $3, $4, $5) returning id`,
      [code, `ب ${code}`, `P ${code}`, settings.chooseChildren ?? false, settings.extraCashDetails ?? false]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1, $2)`, [p!.id, gz]);
    if (rules) await h.admin(`insert into program_rules (program_id, rules) values ($1, $2::jsonb)`, [p!.id, JSON.stringify(rules)]);
    return p!.id;
  };
  /** A pending two-parent family with a head and its application item. */
  const family = async (familyType = 'two_parents') => {
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, created_by) values ($1,'pending_review',$2,'staff','ar',$3) returning id`, [gz, familyType, workerId]);
    const [head] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1980-01-01','female') returning id`, [gz, x!.id]);
    const [item] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, x!.id]);
    return { id: x!.id, head: head!.id, item: item!.id };
  };
  const child = async (hh: string, dob: string, orphan: boolean) => {
    const [c] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'child','Kid',$3,'male') returning id`, [gz, hh, dob]);
    if (orphan) await h.admin(`insert into person_tags (person_id, country_id, tag_id, since) select $1, $2, id, current_date from tags where key = 'orphan'`, [c!.id, gz]);
    return c!.id;
  };
  /** Not now for every listed program except the ones given. */
  const rest = (list: Prog[], except: string[]) => list.filter((p) => !except.includes(p.programId)).map((p) => ({ programId: p.programId, decision: 'not_now', reason: 'no_funding' }));

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const w = await h.newUser([[gz, 'case_worker']]);
    workerId = w.id;
    worker = await h.login(w);
    mgr = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('strong/possible/available computed from rules', async () => {
    const strong = await program([{ field: 'familyType', op: 'is', value: 'two_parents' }]);
    const possible = await program([{ field: 'familyType', op: 'is', value: 'two_parents' }, { field: 'anyCondition', op: 'is', value: true }]);
    const failing = await program([{ field: 'familyType', op: 'is', value: 'widow' }]);
    const open = await program(null);
    const f = await family();
    const res = await getFit(f.id).expect(200);
    const by = (id: string) => (res.body.programs as Prog[]).find((p) => p.programId === id);
    expect(by(strong)).toMatchObject({ strength: 'strong', addedByHand: false, reasons: [{ textEn: 'Family type is two_parents', met: true }] });
    // the case worker cannot read medical answers: unknown, never no
    expect(by(possible)!.strength).toBe('possible');
    expect(by(possible)!.reasons.map((r) => r.met)).toEqual([true, 'unknown']);
    expect(by(failing)).toBeUndefined();
    expect(res.body.others.map((o: { programId: string }) => o.programId)).toContain(failing);
    expect(by(open)).toMatchObject({ strength: 'available', reasons: [{ met: true }] });
    expect(res.body).toMatchObject({ householdStatus: 'pending_review', submittedAt: null, outsideAid: [] });
    // reading only: nothing enrolled
    expect(await h.admin(`select 1 from enrollments where household_id = $1`, [f.id])).toEqual([]);
  });

  it('send for approval refused until every program decided', async () => {
    const f = await family();
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    const [first, ...others] = list;
    await save(f.id, [{ programId: first!.programId, decision: 'confirm' }]).expect(200);
    const r = await submit(f.id).expect(400);
    expect(r.body.error).toBe('program_fit_incomplete');
    expect(r.body.params.programs).toContain('P ');
    await save(f.id, [{ programId: first!.programId, decision: 'confirm' }, ...rest(others, [])]).expect(200);
    const ok = await submit(f.id).expect(200);
    expect(ok.body.submittedAt).not.toBeNull();
    // a later change takes "sent for approval" back
    const again = await save(f.id, [{ programId: first!.programId, decision: 'waitlist' }, ...rest(others, [])]).expect(200);
    expect(again.body.submittedAt).toBeNull();
  });

  it('not now requires a reason', async () => {
    const f = await family();
    const p = (await getFit(f.id).expect(200)).body.programs[0] as Prog;
    expect((await save(f.id, [{ programId: p.programId, decision: 'not_now' }]).expect(422)).body.error).toBe('validation_failed');
    await save(f.id, [{ programId: p.programId, decision: 'not_now', reason: 'other' }]).expect(422);
    const ok = await save(f.id, [{ programId: p.programId, decision: 'not_now', reason: 'other', reasonText: 'Moving abroad' }]).expect(200);
    expect((ok.body.programs as Prog[]).find((x) => x.programId === p.programId)!.decision).toMatchObject({ decision: 'not_now', reason: 'other', reasonText: 'Moving abroad' });
    const row = await h.admin(`select reason, reason_text from program_fit_decisions where household_id = $1`, [f.id]);
    expect(row).toEqual([{ reason: 'other', reason_text: 'Moving abroad' }]);
    // audited
    expect((await h.admin(`select 1 from audit_log where table_name = 'program_fit_decisions'`)).length).toBeGreaterThan(0);
  });

  it('orphan sponsorship requires choosing at least one child under 18 with the Orphan tag', async () => {
    const orphanProg = await program(null, { chooseChildren: true });
    const f = await family();
    const kid = await child(f.id, '2016-05-05', true);
    const untagged = await child(f.id, '2017-05-05', false);
    const adult = await child(f.id, '2000-05-05', true);
    const fit = (await getFit(f.id).expect(200)).body;
    expect(fit.orphanChildren.map((c: { personId: string }) => c.personId)).toEqual([kid]);
    expect((fit.programs as Array<Prog & { extras: string }>).find((p) => p.programId === orphanProg)!.extras).toBe('orphan');
    for (const kids of [[], [untagged], [adult]]) {
      const r = await save(f.id, [{ programId: orphanProg, decision: 'confirm', childPersonIds: kids }]).expect(400);
      expect(r.body.error).toBe('program_fit_children');
    }
    await save(f.id, [{ programId: orphanProg, decision: 'confirm', childPersonIds: [kid] }]).expect(200);
    expect(await h.admin(`select child_person_ids::text[] as k from program_fit_decisions where household_id = $1`, [f.id])).toEqual([{ k: [kid] }]);
  });

  it('a program for any member (students) takes a person of any age, with or without a date of birth, and names itself when none is chosen', async () => {
    const p = await program(null, { chooseChildren: true });
    await h.admin(`update programs set choose_any_member = true where id = $1`, [p]);
    const f = await family();
    const kid = await child(f.id, '2016-05-05', false);
    const adult = await child(f.id, '2000-05-05', false);
    const [grown] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) select country_id, id, 'other_adult', 'No date' from households where id = $1 returning id`, [f.id]);
    const [gone] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, deceased) select country_id, id, 'child', 'Gone', true from households where id = $1 returning id`, [f.id]);
    const fit = (await getFit(f.id).expect(200)).body;
    const offered = fit.members.map((c: { personId: string }) => c.personId);
    for (const id of [kid, adult, grown!.id]) expect(offered).toContain(id);
    expect(offered).not.toContain(gone!.id);
    expect(fit.members.find((c: { personId: string }) => c.personId === grown!.id).ageYears).toBeNull();
    expect(fit.orphanChildren).toEqual([]);
    expect(fit.programs.find((x: Prog) => x.programId === p).anyMember).toBe(true);
    const no = await save(f.id, [{ programId: p, decision: 'confirm', childPersonIds: [gone!.id] }]).expect(400);
    expect(no.body).toMatchObject({ error: 'program_fit_any_member', params: { program: expect.stringContaining('P p_') } });
    await save(f.id, [{ programId: p, decision: 'confirm', childPersonIds: [kid, adult, grown!.id] }]).expect(200);
  });

  it('a program without rules needs no decision before sending for approval', async () => {
    const f = await family('single_father');
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    const ruled = list.filter((p) => p.strength !== 'available');
    expect(ruled.length).toBeLessThan(list.length);
    if (ruled.length) await save(f.id, rest(ruled, [])).expect(200);
    await submit(f.id).expect(200);
  });

  it("add a program the rules didn't suggest", async () => {
    const failing = await program([{ field: 'familyType', op: 'is', value: 'elderly' }]);
    const f = await family();
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    expect(list.find((p) => p.programId === failing)).toBeUndefined();
    const r = await save(f.id, [{ programId: failing, decision: 'waitlist' }]).expect(200);
    expect((r.body.programs as Prog[]).find((p) => p.programId === failing)).toMatchObject({ strength: 'available', addedByHand: true, decision: { decision: 'waitlist' } });
    // a program not active in this country is refused
    const [gone] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, active) values ($1,'x','Off',false) returning id`, [`off_${randomUUID().slice(0, 6)}`]);
    expect((await save(f.id, [{ programId: gone!.id, decision: 'confirm' }]).expect(400)).body.error).toBe('program_fit_program_unavailable');
  });

  it('general cash confirm asks purpose and amount', async () => {
    const cash = await program(null, { extraCashDetails: true });
    const f = await family();
    expect((await save(f.id, [{ programId: cash, decision: 'confirm' }]).expect(400)).body.error).toBe('program_fit_cash_details');
    await save(f.id, [{ programId: cash, decision: 'confirm', extra: { purpose: 'Winter clothing' } }]).expect(422);
    const ok = await save(f.id, [{ programId: cash, decision: 'confirm', extra: { purpose: 'Winter clothing', amount: '300' } }]).expect(200);
    expect((ok.body.programs as Prog[]).find((p) => p.programId === cash)!.decision).toMatchObject({ extra: { purpose: 'Winter clothing', amount: '300' } });
    // waitlist asks nothing more
    await save(f.id, [{ programId: cash, decision: 'waitlist' }]).expect(200);
  });

  it('a program with both settings asks the children and the cash details, and saves both', async () => {
    const both = await program(null, { chooseChildren: true, extraCashDetails: true });
    const f = await family();
    const kid = await child(f.id, '2016-05-05', true);
    expect(((await getFit(f.id).expect(200)).body.programs as Array<Prog & { extras: string }>).find((p) => p.programId === both)!.extras).toBe('both');
    const extra = { purpose: 'School fees', amount: '120.50' };
    expect((await save(f.id, [{ programId: both, decision: 'confirm', childPersonIds: [kid] }]).expect(400)).body.error).toBe('program_fit_cash_details');
    expect((await save(f.id, [{ programId: both, decision: 'confirm', extra }]).expect(400)).body.error).toBe('program_fit_children');
    const ok = await save(f.id, [{ programId: both, decision: 'confirm', extra, childPersonIds: [kid] }]).expect(200);
    expect((ok.body.programs as Prog[]).find((p) => p.programId === both)!.decision).toMatchObject({ extra, childPersonIds: [kid] });
    expect(await h.admin(`select extra, child_person_ids::text[] as k from program_fit_decisions where household_id = $1`, [f.id])).toEqual([{ extra, k: [kid] }]);
  });

  it('approval creates active enrolments for confirmed, waiting_list for waitlisted; undo still works', async () => {
    const a = await program(null);
    const b = await program(null);
    const c = await program(null);
    const f = await family();
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    await save(f.id, [{ programId: a, decision: 'confirm' }, { programId: b, decision: 'waitlist' }, ...rest(list, [a, b])]).expect(200);
    await submit(f.id).expect(200);
    // a body that names other programs than the sent fit is refused, never overridden
    const changed = await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [a, c], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(400);
    expect(changed.body.error).toBe('program_fit_changed');
    expect(await h.admin(`select 1 from enrollments where household_id = $1`, [f.id])).toEqual([]);
    const res = await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [b, a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    expect(res.body.household.status).toBe('active');
    const enr = await h.admin<{ program_id: string; status: string }>(`select program_id, status from enrollments where household_id = $1 order by status`, [f.id]);
    expect(enr).toEqual([{ program_id: a, status: 'active' }, { program_id: b, status: 'waiting_list' }]);
    // once approved, a program the family is in cannot be answered again
    expect((await save(f.id, [{ programId: a, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
    await inGz(h.post(`/api/review/${f.item}/undo`, mgr, {})).expect(201);
    expect(await h.admin(`select 1 from enrollments where household_id = $1`, [f.id])).toEqual([]);
    // the household waiting list puts every chosen program on the waiting list
    await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'waiting_list', programIds: [a, b], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    const wl = await h.admin<{ status: string }>(`select status from enrollments where household_id = $1`, [f.id]);
    expect(wl.map((r) => r.status)).toEqual(['waiting_list', 'waiting_list']);
  });

  it('decide refuses while fit is started but not sent; a family with no fit keeps the body path', async () => {
    const a = await program(null);
    const f = await family();
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    await save(f.id, [{ programId: a, decision: 'confirm' }, ...rest(list, [a])]).expect(200);
    const r = await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(400);
    expect(r.body.error).toBe('program_fit_not_sent');
    await submit(f.id).expect(200);
    await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    const plain = await family();
    await inGz(h.post(`/api/review/${plain.item}/decision`, mgr, { decision: 'approve', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    expect(await h.admin(`select status from enrollments where household_id = $1`, [plain.id])).toEqual([{ status: 'active' }]);
  });

  it('permissions; nothing chosen is sent and approved with no enrolments', async () => {
    const f = await family();
    await getFit(f.id, viewer).expect(200);
    await save(f.id, [], viewer).expect(403);
    await submit(f.id, viewer).expect(403);
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    await save(f.id, rest(list, [])).expect(200);
    // nothing chosen: sending is allowed, and approval adds the family with no enrolments
    expect((await submit(f.id).expect(200)).body.submittedAt).not.toBeNull();
    const r = await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    expect(r.body.household.status).toBe('active');
    expect(await h.admin(`select 1 from enrollments where household_id = $1`, [f.id])).toEqual([]);
    // without program fit an empty list is still refused
    const plain = await family();
    await inGz(h.post(`/api/review/${plain.item}/decision`, mgr, { decision: 'approve', programIds: [], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(422);
  });

  it('program fit can change again after a waiting family is reopened', async () => {
    const a = await program(null);
    const f = await family();
    const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
    const answers = (decision: string) => [{ programId: a, decision }, ...rest(list, [a])];
    await save(f.id, answers('waitlist')).expect(200);
    await submit(f.id).expect(200);
    await inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'waiting_list', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    expect((await save(f.id, answers('confirm')).expect(409)).body.error).toBe('program_fit_closed');
    const again = await inGz(h.post(`/api/households/${f.id}/application/reopen`, mgr, {})).set('Idempotency-Key', randomUUID()).expect(201);
    await save(f.id, answers('confirm')).expect(200);
    await submit(f.id).expect(200);
    await inGz(h.post(`/api/review/${again.body.id}/decision`, mgr, { decision: 'approve', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID()).expect(201);
    expect(await h.admin(`select program_id, status from enrollments where household_id = $1`, [f.id])).toEqual([{ program_id: a, status: 'active' }]);
  });

  describe('an approved family that waits for a program', () => {
    const extra = { purpose: 'Rent', amount: '150' };
    /** An approved family on the waiting list of these programs, each waitlisted at program fit unless `answered` is off. */
    const waitingFor = async (programs: string[], answered = true) => {
      const f = await family();
      await h.admin(`update households set status = 'active' where id = $1`, [f.id]);
      for (const p of programs) {
        await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'waiting_list')`, [gz, f.id, p]);
        if (answered) await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, submitted_at) values ($1,$2,$3,'waitlist',now())`, [f.id, p, gz]);
      }
      return f;
    };
    const answers = (hh: string) => h.admin(`select program_id, decision, extra from program_fit_decisions where household_id = $1 order by decision`, [hh]);

    it('saving one program does not delete the answer of another the family waits for', async () => {
      const [a, b] = [await program(null, { extraCashDetails: true }), await program(null, { extraCashDetails: true })];
      const f = await waitingFor([a, b]);
      await save(f.id, [{ programId: a, decision: 'confirm', extra }]).expect(200);
      expect(await answers(f.id)).toEqual([{ program_id: a, decision: 'confirm', extra }, { program_id: b, decision: 'waitlist', extra: {} }]);
      // only the details are saved: no suggestion opens and the place does not change
      expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'program_suggestion'`, [f.id])).toEqual([]);
      expect((await h.admin<{ status: string }>(`select status from enrollments where household_id = $1`, [f.id])).map((e) => e.status)).toEqual(['waiting_list', 'waiting_list']);
    });

    it('details saved after the approval are not taken as sent once that approval is undone', async () => {
      const a = await program(null, { extraCashDetails: true });
      const f = await family();
      const list = (await getFit(f.id).expect(200)).body.programs as Prog[];
      await save(f.id, [{ programId: a, decision: 'waitlist' }, ...rest(list, [a])]).expect(200);
      await submit(f.id).expect(200);
      const decide = () => inGz(h.post(`/api/review/${f.item}/decision`, mgr, { decision: 'approve', programIds: [a], meeting: MEETING })).set('Idempotency-Key', randomUUID());
      await decide().expect(201);
      await save(f.id, [{ programId: a, decision: 'confirm', extra }]).expect(200);
      await inGz(h.post(`/api/review/${f.item}/undo`, mgr, {})).expect(201);
      // Waitlist was sent, Confirm was not: approving now would enrol the family in a program nobody sent for approval
      expect((await decide().expect(400)).body.error).toBe('program_fit_not_sent');
      await submit(f.id).expect(200);
      await decide().expect(201);
      expect(await h.admin(`select program_id, status from enrollments where household_id = $1`, [f.id])).toEqual([{ program_id: a, status: 'active' }]);
    });

    it('Waitlist and Not now stay refused for a waiting program, and an empty save leaves it alone', async () => {
      const a = await program(null, { extraCashDetails: true });
      const f = await waitingFor([a]);
      for (const decisions of [[{ programId: a, decision: 'waitlist' }], [{ programId: a, decision: 'not_now', reason: 'no_funding' }]]) {
        expect((await save(f.id, decisions).expect(409)).body.error).toBe('program_fit_not_open');
      }
      await save(f.id, []);
      expect(await answers(f.id)).toEqual([{ program_id: a, decision: 'waitlist', extra: {} }]);
    });

    it('a waiting program without extra details still cannot be saved', async () => {
      const a = await program(null);
      const f = await waitingFor([a]);
      expect((await save(f.id, [{ programId: a, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
    });

    it('a waiting program with details that is neither suggested nor answered is listed', async () => {
      const never = [{ field: 'familyType', op: 'is', value: 'widow' }];
      const [cash, plain] = [await program(never, { extraCashDetails: true }), await program(never)];
      const f = await waitingFor([cash, plain], false);
      const fit = (await getFit(f.id).expect(200)).body;
      expect((fit.programs as Prog[]).find((p) => p.programId === cash)).toMatchObject({ strength: 'available', addedByHand: true, extras: 'general_cash', enrolment: 'waiting_list', decision: null });
      expect((fit.programs as Prog[]).find((p) => p.programId === plain)).toBeUndefined();
      expect((fit.others as Prog[]).map((p) => p.programId)).not.toContain(cash);
    });
  });
});

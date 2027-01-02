import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { suggestionFactsKey } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Item = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Program suggestions decided in Needs review, and "application needed" (plan 2026-12-22, Task 6). */
describe('program suggestions and application needed', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let workerId: string;
  let mgr: Session;
  let mgrId: string;
  let sysAdmin: Session;
  let viewer: Session;
  let egMgr: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const list = async (s: Session, qs: string) => (await inGz(h.get(`/api/review${qs}`, s)).expect(200)).body.items as Item[];
  const find = async (id: string, s = mgr, view = 'open') => (await list(s, `?view=${view}&limit=200`)).find((i) => i.id === id);
  const decide = (s: Session, id: string, body: object) => inGz(h.post(`/api/review/${id}/suggestion`, s, body)).set('Idempotency-Key', randomUUID());
  const undo = (s: Session, id: string) => inGz(h.post(`/api/review/${id}/undo`, s, {}));
  const enrollments = (hh: string) => h.admin(`select program_id, status from enrollments where household_id = $1`, [hh]);
  const program = async (settings: { kids?: boolean; cash?: boolean; active?: boolean; oneOff?: boolean } = {}) => {
    const code = `s_${randomUUID().slice(0, 8)}`;
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, choose_children, extra_cash_details, active, one_off) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [code, `ب ${code}`, `P ${code}`, settings.kids ?? false, settings.cash ?? false, settings.active ?? true, settings.oneOff ?? false]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
    return p!.id;
  };
  const seed = async (programId: string, createdBy = workerId, status = 'active') => {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, created_by, address) values ($1,$2,'staff','ar',$3,'{"governorate":"Gaza"}') returning id`, [gz, status, createdBy]);
    const [head] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'head','Fatima','1980-01-01') returning id`, [gz, x!.id]);
    const [son] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'other_adult','Ahmad','2001-01-01') returning id`, [gz, x!.id]);
    const [i] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id, program_id) values ($1,'program_suggestion',$2,$3) returning id`, [gz, x!.id, programId]);
    await h.admin(`insert into program_suggestions (household_id, program_id, country_id, status, facts_hash) values ($1,$2,$3,'known','x')`, [x!.id, programId, gz]);
    return { householdId: x!.id, headId: head!.id, sonId: son!.id, itemId: i!.id };
  };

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
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  it('the item names the program and nothing about why', async () => {
    const p = await program();
    const s = await seed(p);
    const item = (await find(s.itemId, viewer))!;
    expect(item.program).toEqual({ id: p, nameEn: expect.stringContaining('P s_'), nameAr: expect.stringContaining('ب s_'), extras: null, ready: false });
    expect(JSON.stringify(item)).not.toMatch(/reason":"|condition|medical/i);
  });

  it('approve enrols, waiting list waits; Completed reviews counts and shows them', async () => {
    const p = await program();
    const [a, b] = [await seed(p), await seed(p)];
    await decide(mgr, a.itemId, { decision: 'approve' }).expect(201);
    await decide(sysAdmin, b.itemId, { decision: 'waiting_list' }).expect(201);
    expect(await enrollments(a.householdId)).toEqual([{ program_id: p, status: 'active' }]);
    expect(await enrollments(b.householdId)).toEqual([{ program_id: p, status: 'waiting_list' }]);
    expect(await find(a.itemId, mgr, 'done')).toMatchObject({ kind: 'program_suggestion', decidedBy: mgrId, decision: { decision: 'approve', programIds: [p] } });
    expect((await inGz(h.get('/api/review/done-counts', mgr)).expect(200)).body).toMatchObject({ approve: 1, waiting_list: 1 });
    expect((await decide(mgr, a.itemId, { decision: 'approve' }).expect(409)).body.error).toBe('already_decided');
    // the family is told nothing by this decision
    expect(await h.admin(`select 1 from outbox_messages where household_id = $1`, [a.householdId])).toEqual([]);
  });

  it('nobody decides for a family they registered; only approvers decide; another country sees nothing', async () => {
    const p = await program();
    const own = await seed(p, mgrId);
    for (const d of [{ decision: 'approve' }, { decision: 'deny', reason: 'no_funding' }]) {
      const r = await decide(mgr, own.itemId, d).expect(403);
      expect(r.body.error).toBe('own_intake');
      expect(r.body.message).toMatch(/Another Country Manager or System Admin/);
    }
    for (const s of [worker, viewer]) expect((await decide(s, own.itemId, { decision: 'approve' }).expect(403)).body.error).toBe('permission_denied');
    await h.post(`/api/review/${own.itemId}/suggestion`, egMgr, { decision: 'approve' }).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(404);
    expect(await enrollments(own.householdId)).toEqual([]);
  });

  it('a denial needs a reason and keeps the facts of the family as they are now', async () => {
    const p = await program();
    const s = await seed(p);
    await decide(mgr, s.itemId, { decision: 'deny' }).expect(422);
    await decide(mgr, s.itemId, { decision: 'deny', reason: 'other' }).expect(422);
    await decide(mgr, s.itemId, { decision: 'deny', reason: 'family_declined' }).expect(201);
    expect(await enrollments(s.householdId)).toEqual([]);
    const key = suggestionFactsKey({ governorate: 'Gaza', memberCount: 2, headTags: [], tags: [] });
    expect(await h.admin(`select status, facts_hash = md5($2) as same from program_suggestions where household_id = $1`, [s.householdId, key])).toEqual([{ status: 'denied', same: true }]);
  });

  it('is refused when the family is no longer approved, is in the program already, or the program is off', async () => {
    const p = await program();
    const gone = await seed(p, workerId, 'inactive');
    expect((await decide(mgr, gone.itemId, { decision: 'approve' }).expect(409)).body.error).toBe('not_active');
    const twice = await seed(p);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'waiting_list')`, [gz, twice.householdId, p]);
    expect((await decide(mgr, twice.itemId, { decision: 'approve' }).expect(409)).body.error).toBe('already_enrolled');
    const off = await seed(await program({ active: false }));
    expect((await decide(mgr, off.itemId, { decision: 'approve' }).expect(422)).body.error).toBe('program_unavailable');
  });

  it('a program that asks for cash details is approved only after program fit has them', async () => {
    const p = await program({ cash: true });
    const s = await seed(p);
    expect((await find(s.itemId))!.program).toMatchObject({ extras: 'general_cash', ready: false });
    const r = await decide(mgr, s.itemId, { decision: 'approve' }).expect(409);
    expect(r.body).toMatchObject({ error: 'suggestion_needs_details' });
    const fitPath = `/api/households/${s.householdId}/program-fit`;
    expect((await inGz(h.get(fitPath, worker)).expect(200)).body.openSuggestions).toEqual([p]);
    const save = (decisions: object[]) => inGz(h.put(fitPath, worker, { decisions }));
    // an approved family: a one-time program takes it on the distribution, and "Not now" to a suggestion is said in Needs review
    const other = await program({ oneOff: true });
    expect((await save([{ programId: other, decision: 'confirm' }]).expect(409)).body.error).toBe('program_fit_not_open');
    expect((await save([{ programId: p, decision: 'not_now', reason: 'criteria' }]).expect(409)).body.error).toBe('program_fit_not_open');
    await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, submitted_at) values ($1,$2,$3,'confirm', now())`, [s.householdId, other, gz]);
    await save([{ programId: p, decision: 'confirm', extra: { purpose: 'Rent', amount: '150' } }]).expect(200);
    expect(await h.admin(`select submitted_at is not null as sent from program_fit_decisions where household_id = $1 and program_id = $2`, [s.householdId, other])).toEqual([{ sent: true }]);
    expect((await find(s.itemId))!.program.ready).toBe(true);
    await decide(mgr, s.itemId, { decision: 'approve' }).expect(201);
    expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'active' }]);
    expect((await save([{ programId: p, decision: 'confirm', extra: { purpose: 'Food', amount: '1' } }]).expect(409)).body.error).toBe('program_fit_not_open');
  });

  it('the decider takes a decision back on the same day; nobody else does, and not after the place changed', async () => {
    const p = await program();
    const [a, d, moved] = [await seed(p), await seed(p), await seed(p)];
    await decide(mgr, a.itemId, { decision: 'approve' }).expect(201);
    expect((await undo(sysAdmin, a.itemId).expect(403)).body.error).toBe('not_decider');
    await undo(mgr, a.itemId).expect(201);
    expect(await enrollments(a.householdId)).toEqual([]);
    expect((await find(a.itemId))!.status).toBe('open');
    await decide(mgr, d.itemId, { decision: 'deny', reason: 'criteria' }).expect(201);
    await undo(mgr, d.itemId).expect(201);
    expect(await h.admin(`select status from program_suggestions where household_id = $1`, [d.householdId])).toEqual([{ status: 'known' }]);
    await decide(mgr, moved.itemId, { decision: 'waiting_list' }).expect(201);
    await h.admin(`update enrollments set status = 'active' where household_id = $1`, [moved.householdId]);
    expect((await undo(mgr, moved.itemId).expect(409)).body.error).toBe('changed_since');
  });

  describe('the end of a family\'s place in a program', () => {
    const act = (verb: 'end' | 'enrol', s: Session, hh: string, p: string, country = gz) => h.post(`/api/households/${hh}/programs/${p}/${verb}`, s, {}).set('x-country-id', country).set('Idempotency-Key', randomUUID());
    const join = async (p: string) => {
      const s = await seed(p);
      await decide(mgr, s.itemId, { decision: 'approve' }).expect(201);
      return s;
    };
    const rule = (p: string, rules: object[]) => h.admin(`insert into program_rules (program_id, rules) values ($1,$2)`, [p, JSON.stringify(rules)]);

    it('an approver ends it, the place is free, no message goes out, and the same facts do not suggest it again', async () => {
      const p = await program();
      await rule(p, [{ field: 'governorate', op: 'is', value: 'Gaza' }]);
      const s = await join(p);
      expect((await act('end', mgr, s.householdId, p).expect(201)).body).toEqual({ householdId: s.householdId, programId: p, status: 'ended' });
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'ended' }]);
      const counts = (await inGz(h.get('/api/programs/active-counts', mgr)).expect(200)).body.counts;
      expect(counts[p]).toBeUndefined();
      expect(await h.admin(`select 1 from outbox_messages where household_id = $1`, [s.householdId])).toEqual([]);
      const key = suggestionFactsKey({ governorate: 'Gaza', memberCount: 2, headTags: [], tags: [] });
      expect(await h.admin(`select status, facts_hash = md5($2) as same from program_suggestions where household_id = $1`, [s.householdId, key])).toEqual([{ status: 'denied', same: true }]);
      expect((await undo(mgr, s.itemId).expect(409)).body.error).toBe('changed_since');
    });

    it('works for a family that is no longer active, and a program that is off', async () => {
      const p = await program();
      const s = await join(p);
      await h.admin(`update households set status = 'inactive' where id = $1`, [s.householdId]);
      await h.admin(`update programs set active = false where id = $1`, [p]);
      await act('end', mgr, s.householdId, p).expect(201);
    });

    it('an approver without medical access ends a place in a program with medical rules, and no trace of the match is written', async () => {
      const p = await program();
      const s = await join(p);
      await h.admin(`delete from program_suggestions where household_id = $1`, [s.householdId]);
      await rule(p, [{ field: 'anyCondition', op: 'is', value: true }]);
      const u = await h.newUser([[gz, 'country_manager']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','revoke')`, [u.id, gz]);
      await act('end', await h.login(u), s.householdId, p).expect(201);
      expect(await h.admin(`select 1 from program_suggestions where household_id = $1`, [s.householdId])).toEqual([]);
    });

    it('refusals', async () => {
      const p = await program();
      const s = await join(p);
      expect((await act('end', worker, s.householdId, p).expect(403)).body.error).toBe('permission_denied');
      await act('end', egMgr, s.householdId, p, eg).expect(404);
      expect((await act('end', mgr, s.householdId, await program()).expect(409)).body.error).toBe('not_in_program');
      const own = await seed(p, mgrId);
      await decide(sysAdmin, own.itemId, { decision: 'approve' }).expect(201);
      expect((await act('end', mgr, own.householdId, p).expect(403)).body.error).toBe('own_intake');
      const r = await Promise.all([act('end', mgr, s.householdId, p), act('end', sysAdmin, s.householdId, p)]);
      expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    });

    it('a family whose place ended is enrolled again from today', async () => {
      const p = await program();
      const s = await join(p);
      await h.admin(`update enrollments set started_on = started_on - 30 where household_id = $1`, [s.householdId]);
      await act('end', mgr, s.householdId, p).expect(201);
      await act('enrol', mgr, s.householdId, p).expect(201);
      expect(await h.admin(`select status, started_on = (now() at time zone 'utc')::date as today from enrollments where household_id = $1 order by started_on`, [s.householdId]))
        .toEqual([{ status: 'ended', today: false }, { status: 'active', today: true }]);
      expect((await act('enrol', mgr, s.householdId, p).expect(409)).body.error).toBe('already_enrolled');
    });
  });

  describe('from the waiting list of a program into it', () => {
    const enrol = (s: Session, hh: string, p: string, country = gz) => h.post(`/api/households/${hh}/programs/${p}/enrol`, s, {}).set('x-country-id', country).set('Idempotency-Key', randomUUID());
    const wait = async (p: string) => {
      const s = await seed(p);
      await decide(mgr, s.itemId, { decision: 'waiting_list' }).expect(201);
      return s;
    };
    const fitPath = (hh: string) => `/api/households/${hh}/program-fit`;
    const openItems = (hh: string) => h.admin(`select 1 from review_items where household_id = $1 and status = 'open'`, [hh]);

    it('an approver enrols a family from the program waiting list', async () => {
      const p = await program();
      const s = await wait(p);
      await h.admin(`update enrollments set started_on = started_on - 30 where household_id = $1`, [s.householdId]);
      expect((await enrol(mgr, s.householdId, p).expect(201)).body).toEqual({ householdId: s.householdId, programId: p, status: 'active' });
      expect(await h.admin(`select program_id, status, started_on = (now() at time zone 'utc')::date as today, review_item_id from enrollments where household_id = $1`, [s.householdId]))
        .toEqual([{ program_id: p, status: 'active', today: true, review_item_id: s.itemId }]);
      expect(await h.admin(`select 1 from outbox_messages where household_id = $1`, [s.householdId])).toEqual([]);
      // the waiting-list decision is history now
      expect((await undo(mgr, s.itemId).expect(409)).body.error).toBe('changed_since');
    });

    it('the same for a program waitlisted at program fit and approved with the family', async () => {
      const p = await program();
      const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, created_by) values ($1,'pending_review','staff','ar',$2) returning id`, [gz, workerId]);
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'head','Salma','1980-01-01')`, [gz, x!.id]);
      const [item] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, x!.id]);
      await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, submitted_at) values ($1,$2,$3,'waitlist',now())`, [x!.id, p, gz]);
      await inGz(h.post(`/api/review/${item!.id}/decision`, mgr, { decision: 'approve', programIds: [p], meeting: { date: '2026-12-11', method: 'in_person' } })).set('Idempotency-Key', randomUUID()).expect(201);
      expect(await enrollments(x!.id)).toEqual([{ program_id: p, status: 'waiting_list' }]);
      await enrol(sysAdmin, x!.id, p).expect(201);
      expect(await enrollments(x!.id)).toEqual([{ program_id: p, status: 'active' }]);
    });

    it('refusals', async () => {
      const p = await program();
      const own = await seed(p, mgrId);
      await decide(sysAdmin, own.itemId, { decision: 'waiting_list' }).expect(201);
      expect((await enrol(mgr, own.householdId, p).expect(403)).body.error).toBe('own_intake');
      const s = await wait(p);
      expect((await enrol(worker, s.householdId, p).expect(403)).body.error).toBe('permission_denied');
      await enrol(egMgr, s.householdId, p, eg).expect(404);
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'waiting_list' }]);
      // the family itself still waits: it is reviewed again first
      await h.admin(`update households set status = 'waiting_list' where id = $1`, [own.householdId]);
      expect((await enrol(sysAdmin, own.householdId, p).expect(409)).body.error).toBe('not_active');
      expect((await enrol(mgr, s.householdId, await program()).expect(409)).body.error).toBe('not_waiting_for_program');
      await enrol(mgr, s.householdId, p).expect(201);
      expect((await enrol(mgr, s.householdId, p).expect(409)).body.error).toBe('already_enrolled');
      const off = await program();
      const t = await wait(off);
      await h.admin(`update programs set active = false where id = $1`, [off]);
      expect((await enrol(mgr, t.householdId, off).expect(422)).body.error).toBe('program_unavailable');
    });

    it('two approvers at once: one enrols it, the other is told it no longer waits', async () => {
      const p = await program();
      const s = await wait(p);
      const res = await Promise.all([enrol(mgr, s.householdId, p), enrol(sysAdmin, s.householdId, p)]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(res.find((r) => r.status === 409)!.body.error).toBe('already_enrolled');
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'active' }]);
    });

    it('a program that asks for cash details needs them first', async () => {
      const p = await program({ cash: true });
      const s = await wait(p);
      expect((await enrol(mgr, s.householdId, p).expect(409)).body.error).toBe('suggestion_needs_details');
      await inGz(h.put(fitPath(s.householdId), worker, { decisions: [{ programId: p, decision: 'confirm', extra: { purpose: 'Rent', amount: '150' } }] })).expect(200);
      expect(await openItems(s.householdId)).toEqual([]);
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'waiting_list' }]);
      await enrol(mgr, s.householdId, p).expect(201);
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'active' }]);
    });

    it('the same for a program that asks for children', async () => {
      const p = await program({ kids: true });
      const s = await wait(p);
      const [kid] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'child','Omar','2016-05-05') returning id`, [gz, s.householdId]);
      await h.admin(`insert into person_tags (person_id, country_id, tag_id, since) select $1, $2, id, current_date from tags where key = 'orphan'`, [kid!.id, gz]);
      expect((await enrol(mgr, s.householdId, p).expect(409)).body.error).toBe('suggestion_needs_details');
      await inGz(h.put(fitPath(s.householdId), worker, { decisions: [{ programId: p, decision: 'confirm', childPersonIds: [kid!.id] }] })).expect(200);
      expect(await openItems(s.householdId)).toEqual([]);
      await enrol(mgr, s.householdId, p).expect(201);
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p, status: 'active' }]);
    });
  });

  describe('application needed', () => {
    const add = (s: Session, hh: string, body: object) => inGz(h.post(`/api/households/${hh}/application-needed`, s, body));
    const done = (s: Session, id: string) => inGz(h.post(`/api/review/${id}/application-needed/done`, s, {})).set('Idempotency-Key', randomUUID());

    it('staff add it for a person with a note; one open item per person; Done closes it', async () => {
      const s = await seed(await program());
      const r = await add(worker, s.householdId, { personId: s.sonId, note: 'Best reached in the evening' }).expect(201);
      expect(await find(r.body.id, worker)).toMatchObject({ kind: 'application_needed', person: { id: s.sonId, nameEn: 'Ahmad' }, note: 'Best reached in the evening' });
      expect((await add(worker, s.householdId, { personId: s.sonId }).expect(409)).body.error).toBe('application_needed_open');
      await add(worker, s.householdId, { personId: s.headId }).expect(201);
      // the note is private text: the audit trail records that it was set, never its words
      const audit = await h.admin<{ after: object; changed_fields: string[] }>(`select after, changed_fields from audit_log where table_name = 'review_items' and row_id = $1`, [r.body.id]);
      expect(audit[0]!.changed_fields).toContain('note');
      expect(JSON.stringify(audit)).not.toContain('evening');
      await done(worker, r.body.id).expect(201);
      expect((await done(worker, r.body.id).expect(409)).body.error).toBe('already_decided');
      await add(worker, s.householdId, { personId: s.sonId }).expect(201);
    });

    it('refuses a person of another family or a deceased one, a reader, a System Admin and another country', async () => {
      const [a, b] = [await seed(await program()), await seed(await program())];
      expect((await add(worker, a.householdId, { personId: b.sonId }).expect(422)).body.error).toBe('person_not_in_family');
      await h.admin(`update persons set deceased = true where id = $1`, [a.sonId]);
      expect((await add(worker, a.householdId, { personId: a.sonId }).expect(422)).body.error).toBe('person_not_in_family');
      for (const s of [viewer, sysAdmin]) expect((await add(s, b.householdId, { personId: b.sonId }).expect(403)).body.error).toBe('permission_denied');
      await h.post(`/api/households/${b.householdId}/application-needed`, egMgr, { personId: b.sonId }).set('x-country-id', eg).expect(404);
    });
  });
});

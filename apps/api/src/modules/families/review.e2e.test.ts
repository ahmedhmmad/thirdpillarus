import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { ReviewService } from './review.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Item = { id: string; kind: string; status: string; household: { id: string; refCode: string | null; status: string }; person: { id: string } | null; decision: unknown };

const MEETING = { date: '2026-12-11', method: 'in_person' };

describe('review queue', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let intakeW: Session; // case worker: creates intakes
  let intakeWId: string;
  let mgr: Session; // country manager: decides
  let mgrId: string;
  let mgr2: Session;
  let both: Session; // case worker AND country manager in GZ
  let bothId: string;
  let sharia: Session;
  let viewer: Session;
  let egMgr: Session;
  let p1: string;
  let p2: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const list = (s: Session, qs = '') => inGz(h.get(`/api/review${qs}`, s));
  const decide = (s: Session, id: string, body: object, key: string = randomUUID()) => inGz(h.post(`/api/review/${id}/decision`, s, body)).set('Idempotency-Key', key);
  const approve = (s: Session, id: string, programIds = [p1, p2]) => decide(s, id, { decision: 'approve', programIds, meeting: MEETING });
  const hh = async (id: string) => (await h.admin<{ status: string; ref_code: string | null; approved_by: string | null; approved_at: Date | null }>(`select status, ref_code, approved_by, approved_at from households where id = $1`, [id]))[0]!;
  const enrollments = (id: string) => h.admin<{ program_id: string; status: string }>(`select program_id, status from enrollments where household_id = $1 order by status, program_id`, [id]);

  /** A pending household with a head, and its application item, straight in the database. */
  async function seed(o: { createdBy?: string | null; familyType?: string; kinds?: string[]; country?: string; createdAt?: string } = {}) {
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, created_by) values ($1,'pending_review',$2,'staff','ar',$3) returning id`,
      [o.country ?? gz, o.familyType ?? 'two_parents', o.createdBy === undefined ? intakeWId : o.createdBy],
    );
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','male') returning id`, [o.country ?? gz, x!.id, `Seed ${randomUUID().slice(0, 6)}`]);
    const items: Record<string, string> = {};
    for (const kind of o.kinds ?? ['application']) {
      const [i] = await h.admin<{ id: string }>(
        `insert into review_items (country_id, kind, household_id, person_id, created_at) values ($1,$2,$3,$4,coalesce($5::timestamptz, now())) returning id`,
        [o.country ?? gz, kind, x!.id, kind === 'zakat_review' ? p!.id : null, o.createdAt ?? null],
      );
      items[kind] = i!.id;
    }
    return { householdId: x!.id, personId: p!.id, items };
  }

  // ---- the intake form (a copy of the two-parent shape of the intake tests, minus the married son)
  let seq = 0;
  const member = (key: string, o: Record<string, unknown>) => named({ key, nameEn: `${key} rev ${seq}`, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
  function form(o: { nonkin?: boolean; papers?: boolean; unsure?: boolean; missing?: Array<{ personKey: string; documentTypeId: string; reason: string }> } = {}) {
    seq += 1;
    const members = o.nonkin
      ? [member('carer', { roleInHousehold: 'head', gender: 'female', maritalStatus: 'single' }), member('kid', { roleInHousehold: 'other_child', dob: '2015-03-03' })]
      : [
          member('husband', { roleInHousehold: 'head', maritalStatus: 'married' }),
          member('wife', { roleInHousehold: 'spouse', gender: 'female', maritalStatus: 'married', dob: '1984-02-02' }),
          member('kid', { roleInHousehold: 'child', dob: '2015-03-03' }),
        ];
    if (o.unsure) members[0]!.sayyid = 'unsure';
    const whole = completeIntake({
      familyType: o.nonkin ? 'nonkin' : 'two_parents',
      units: [{ key: 'u1', headKey: members[0]!.key, members }],
      address: { governorate: 'Gaza', area: 'Rimal' },
      housing: 'renting',
      children: [{ personKey: 'kid', schooling: 'in_school' }],
      ...(o.nonkin
        ? { caretaker: { related: false, description: 'A neighbour', fatherStatus: { status: 'deceased' }, motherStatus: { status: 'missing' }, careSince: '2025-01-01', expectedLength: 'long_term' } }
        : {}),
      ...(o.missing ? { missingDocuments: o.missing } : {}),
      consent: { privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: members.map((m) => ({ personKey: m.key, agreed: true })) },
    }, { country: 'GZ' });
    // every paper attached: nothing is missing
    return o.papers ? { ...whole, documents: (whole as unknown as { documents: object[] }).documents.map((d) => ({ ...d, state: 'file', reason: undefined })) } : whole;
  }
  async function submitIntake(s: Session, payload: object) {
    const d = await inGz(h.post('/api/intake/drafts', s, {})).expect(201);
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, s, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, s, {})).set('Idempotency-Key', randomUUID()).expect(201);
    return res.body.householdIds as string[];
  }
  const itemsOf = (householdId: string) => h.admin<{ id: string; kind: string; status: string; person_id: string | null }>(`select id, kind, status, person_id from review_items where household_id = $1 order by kind, created_at`, [householdId]);
  const typeId = async (name: string) => (await h.admin<{ id: string }>(`select id from document_types where name_en = $1`, [name]))[0]!.id;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const w = await h.newUser([[gz, 'case_worker']]);
    intakeWId = w.id;
    intakeW = await h.login(w);
    const m = await h.newUser([[gz, 'country_manager']]);
    mgrId = m.id;
    mgr = await h.login(m);
    mgr2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    const b = await h.newUser([[gz, 'case_worker'], [gz, 'country_manager']]);
    bothId = b.id;
    both = await h.login(b);
    sharia = await h.login(await h.newUser([[gz, 'sharia_reviewer']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
    for (const code of ['P1', 'P2']) {
      const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,$1,$1) returning id`, [`${code}-${randomUUID().slice(0, 4)}`]);
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
      if (code === 'P1') p1 = p!.id;
      else p2 = p!.id;
    }
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('approval', () => {
    it('approve assigns TP-GZ-00001, sets active and creates two enrollments; a replay with the same key changes nothing', async () => {
      const s = await seed();
      const key = randomUUID();
      const res = await decide(mgr, s.items.application!, { decision: 'approve', programIds: [p1, p2], meeting: MEETING, comment: 'Met in the office' }, key).expect(201);
      expect(res.body).toMatchObject({ id: s.items.application, status: 'done', household: { id: s.householdId, status: 'active', refCode: 'TP-GZ-00001' } });
      expect(await hh(s.householdId)).toMatchObject({ status: 'active', ref_code: 'TP-GZ-00001', approved_by: mgrId });
      expect((await hh(s.householdId)).approved_at).toBeTruthy();
      expect((await enrollments(s.householdId)).map((e) => e.status)).toEqual(['active', 'active']);
      const [item] = await h.admin<{ status: string; decided_by: string; decision: { decision: string; comment: string } }>(`select status, decided_by, decision from review_items where id = $1`, [s.items.application]);
      expect(item).toMatchObject({ status: 'done', decided_by: mgrId, decision: { decision: 'approve', comment: 'Met in the office' } });
      // the same Idempotency-Key replays the stored answer; a new key on a decided item is 409
      const replay = await decide(mgr, s.items.application!, { decision: 'approve', programIds: [p1, p2], meeting: MEETING, comment: 'Met in the office' }, key).expect(201);
      expect(replay.body.household.refCode).toBe('TP-GZ-00001');
      const again = await approve(mgr, s.items.application!).expect(409);
      expect(again.body.error).toBe('already_decided');
      expect((await enrollments(s.householdId)).length).toBe(2);
    });

    it('is refused without a meeting, without programs, and for a program that is not available in the country (422)', async () => {
      const s = await seed();
      await decide(mgr, s.items.application!, { decision: 'approve', programIds: [p1] }).expect(422);
      await decide(mgr, s.items.application!, { decision: 'approve', programIds: [], meeting: MEETING }).expect(422);
      const [off] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,'x','x') returning id`, [`OFF-${randomUUID().slice(0, 4)}`]); // in no country
      const res = await approve(mgr, s.items.application!, [off!.id]).expect(422);
      expect(res.body.error).toBe('program_unavailable');
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review', ref_code: null });
    });

    it('a Case Worker who created the intake is refused with 403 own_intake even when they also hold Country Manager (Review Focus 3)', async () => {
      const ids = await submitIntake(both, form());
      const [app] = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'application');
      const res = await approve(both, app!.id).expect(403);
      expect(res.body.error).toBe('own_intake');
      expect(res.body.message).toContain('Another Country Manager or System Admin must decide it'); // says who can
      expect(await hh(ids[0]!)).toMatchObject({ status: 'pending_review', ref_code: null });
      expect((await h.admin(`select 1 from households where id = $1 and created_by = $2`, [ids[0], bothId])).length).toBe(1);
      // deny and waiting list are the same decision: also refused
      await decide(both, app!.id, { decision: 'deny', reason: 'criteria' }).expect(403);
      // somebody else decides it
      await approve(mgr, app!.id).expect(201);
    });

    it('Case Worker, View Only, Sharia Reviewer and a manager of another country cannot decide (403)', async () => {
      const s = await seed();
      for (const x of [intakeW, viewer, sharia]) await approve(x, s.items.application!).expect(403);
      await h.post(`/api/review/${s.items.application}/decision`, egMgr, { decision: 'deny', reason: 'criteria' }).set('x-country-id', gz).set('Idempotency-Key', randomUUID()).expect(403);
      await h.post(`/api/review/${s.items.application}/decision`, egMgr, { decision: 'deny', reason: 'criteria' }).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(404); // not in EG
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review' });
    });

    it('a nonkin household cannot be approved or waitlisted until the safeguarding item is done', async () => {
      const ids = await submitIntake(intakeW, form({ nonkin: true, papers: true }));
      const items = await itemsOf(ids[0]!);
      expect(items.map((i) => i.kind).filter((k) => k !== 'zakat_review')).toEqual(['application', 'safeguarding_visit']);
      const app = items.find((i) => i.kind === 'application')!;
      const visit = items.find((i) => i.kind === 'safeguarding_visit')!;
      expect((await approve(mgr, app.id).expect(422)).body.error).toBe('safeguarding_pending');
      expect((await decide(mgr, app.id, { decision: 'waiting_list', programIds: [p1], meeting: MEETING }).expect(422)).body.error).toBe('safeguarding_pending');

      // the visit: concerns need a comment, a future date is refused, and the comment becomes a case note
      await inGz(h.post(`/api/review/${visit.id}/safeguarding`, mgr, { visitedOn: '2026-12-10', outcome: 'concerns' })).expect(422);
      await inGz(h.post(`/api/review/${visit.id}/safeguarding`, mgr, { visitedOn: '2999-01-01', outcome: 'no_concerns' })).expect(422);
      await inGz(h.post(`/api/review/${visit.id}/safeguarding`, intakeW, { visitedOn: '2026-12-10', outcome: 'no_concerns' })).expect(403);
      await inGz(h.post(`/api/review/${visit.id}/safeguarding`, mgr, { visitedOn: '2026-12-10', outcome: 'concerns', comment: 'Child seems underfed' })).expect(201);
      const notes = await h.admin<{ body: string }>(`select body from case_notes where household_id = $1 and body like 'Safeguarding visit%'`, [ids[0]]);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.body).toContain('Child seems underfed');
      await inGz(h.post(`/api/review/${visit.id}/safeguarding`, mgr, { visitedOn: '2026-12-10', outcome: 'no_concerns' })).expect(409);
      // an application item is not a visit
      expect((await inGz(h.post(`/api/review/${app.id}/safeguarding`, mgr, { visitedOn: '2026-12-10', outcome: 'no_concerns' })).expect(422)).body.error).toBe('wrong_kind');

      await approve(mgr, app.id).expect(201);
      expect(await hh(ids[0]!)).toMatchObject({ status: 'active' });
    });

    it('waiting list sets waiting_list with waiting_list enrollments and no ref code', async () => {
      const s = await seed();
      const res = await decide(mgr, s.items.application!, { decision: 'waiting_list', programIds: [p1], meeting: MEETING }).expect(201);
      expect(res.body.household).toMatchObject({ status: 'waiting_list', refCode: null });
      expect(await hh(s.householdId)).toMatchObject({ status: 'waiting_list', ref_code: null, approved_by: null });
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p1, status: 'waiting_list' }]);
    });

    it('deny sets denied; the reason other needs a comment (422)', async () => {
      const s = await seed();
      await decide(mgr, s.items.application!, { decision: 'deny', reason: 'other' }).expect(422);
      await decide(mgr, s.items.application!, { decision: 'deny', reason: 'bogus' }).expect(422);
      await decide(mgr, s.items.application!, { decision: 'deny', reason: 'other', comment: 'Outside our area' }).expect(201);
      expect(await hh(s.householdId)).toMatchObject({ status: 'denied', ref_code: null });
      expect(await enrollments(s.householdId)).toEqual([]);
      const t = await seed();
      await decide(mgr, t.items.application!, { decision: 'deny', reason: 'criteria' }).expect(201);
    });

    it('a zakat_review item is not an application: the decision route answers 422 wrong_kind', async () => {
      const s = await seed({ kinds: ['zakat_review'] });
      expect((await approve(mgr, s.items.zakat_review!).expect(422)).body.error).toBe('wrong_kind');
      expect((await inGz(h.post(`/api/review/${randomUUID()}/safeguarding`, mgr, { visitedOn: '2026-12-10', outcome: 'no_concerns' })).expect(404)).status).toBe(404);
    });
  });

  describe('undo', () => {
    it('restores pending_review and removes the enrollments, never reuses the ref code, and is refused the next day', async () => {
      const s = await seed();
      const first = (await approve(mgr, s.items.application!).expect(201)).body.household.refCode as string;
      // only the decider
      expect((await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr2)).expect(403)).body.error).toBe('not_decider');
      await inGz(h.post(`/api/review/${s.items.application}/undo`, intakeW)).expect(403);
      const undone = await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr)).expect(201);
      expect(undone.body).toMatchObject({ status: 'open', household: { status: 'pending_review' } });
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review', ref_code: null, approved_by: null, approved_at: null });
      expect(await enrollments(s.householdId)).toEqual([]);
      const [item] = await h.admin<{ status: string; decision: unknown; decided_by: string | null; decided_at: Date | null }>(`select status, decision, decided_by, decided_at from review_items where id = $1`, [s.items.application]);
      expect(item).toEqual({ status: 'open', decision: null, decided_by: null, decided_at: null });
      // the counter is never decremented: the same household approved again gets a NEW code
      const second = (await approve(mgr, s.items.application!).expect(201)).body.household.refCode as string;
      expect(second).not.toBe(first);
      expect(Number(second.slice(-5))).toBeGreaterThan(Number(first.slice(-5)));
      expect((await h.admin(`select 1 from households where ref_code = $1`, [first])).length).toBe(0);

      // the next day: refused
      await h.admin(`update review_items set decided_at = now() - interval '1 day' where id = $1`, [s.items.application]);
      expect((await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr)).expect(422)).body.error).toBe('undo_window_closed');
      expect(await hh(s.householdId)).toMatchObject({ status: 'active', ref_code: second });
    });

    it('is refused once something built on the decision changed, and for an item that is not decided', async () => {
      const s = await seed();
      await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr)).expect(409); // still open
      await approve(mgr, s.items.application!).expect(201);
      await h.admin(`update enrollments set status = 'ended' where household_id = $1 and program_id = $2`, [s.householdId, p1]);
      expect((await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr)).expect(409)).body.error).toBe('changed_since');
      const t = await seed();
      await approve(mgr, t.items.application!).expect(201);
      await h.admin(`update households set status = 'inactive' where id = $1`, [t.householdId]);
      expect((await inGz(h.post(`/api/review/${t.items.application}/undo`, mgr)).expect(409)).body.error).toBe('changed_since');
    });

    it('undoes a denial too', async () => {
      const s = await seed();
      await decide(mgr, s.items.application!, { decision: 'deny', reason: 'duplicate' }).expect(201);
      await inGz(h.post(`/api/review/${s.items.application}/undo`, mgr)).expect(201);
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review' });
    });
  });

  describe('waiting list, reviewed again', () => {
    const wait = (s: Session, id: string, programIds = [p1]) => decide(s, id, { decision: 'waiting_list', programIds, meeting: MEETING });
    const reopen = (s: Session, householdId: string, key: string = randomUUID(), country = gz) =>
      h.post(`/api/households/${householdId}/application/reopen`, s, {}).set('x-country-id', country).set('Idempotency-Key', key);
    const undo = (id: string) => inGz(h.post(`/api/review/${id}/undo`, mgr));
    const waiting = async (createdBy?: string) => {
      const s = await seed(createdBy ? { createdBy } : {});
      await wait(mgr, s.items.application!).expect(201);
      return s;
    };

    it('a manager puts a waiting family back in Needs review and approves it', async () => {
      const s = await waiting();
      const res = await reopen(mgr, s.householdId).expect(201);
      expect(res.body).toEqual({ id: expect.any(String), status: 'open', household: { id: s.householdId, status: 'pending_review' } });
      expect(res.body.id).not.toBe(s.items.application);
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review', ref_code: null });
      expect(await enrollments(s.householdId)).toEqual([]);
      const items = await h.admin<{ id: string; status: string; decision: { decision: string } | null }>(`select id, status, decision from review_items where household_id = $1 and kind = 'application' order by created_at`, [s.householdId]);
      expect(items).toEqual([
        { id: s.items.application, status: 'done', decision: expect.objectContaining({ decision: 'waiting_list' }) },
        { id: res.body.id, status: 'open', decision: null },
      ]);
      const ok = await approve(mgr, res.body.id).expect(201);
      expect(ok.body.household).toMatchObject({ status: 'active', refCode: expect.stringMatching(/^TP-GZ-/) });
      expect((await hh(s.householdId)).approved_by).toBe(mgrId);
      expect((await enrollments(s.householdId)).map((e) => e.status)).toEqual(['active', 'active']);
    });

    it('works on a later day and for a manager who did not make the first decision', async () => {
      const s = await waiting();
      await h.admin(`update review_items set created_at = now() - interval '50 days', decided_at = now() - interval '40 days' where id = $1`, [s.items.application]);
      const res = await reopen(mgr2, s.householdId).expect(201);
      await approve(mgr2, res.body.id).expect(201);
      expect(await hh(s.householdId)).toMatchObject({ status: 'active' });
    });

    it('whoever registered the family is refused with own_intake', async () => {
      const s = await waiting(bothId);
      expect((await reopen(both, s.householdId).expect(403)).body.error).toBe('own_intake');
      expect(await hh(s.householdId)).toMatchObject({ status: 'waiting_list' });
      expect(await enrollments(s.householdId)).toEqual([{ program_id: p1, status: 'waiting_list' }]);
      expect((await itemsOf(s.householdId)).map((i) => i.status)).toEqual(['done']);
    });

    it('only an approver of this country', async () => {
      const s = await waiting();
      for (const x of [intakeW, viewer]) expect((await reopen(x, s.householdId).expect(403)).body.error).toBe('permission_denied');
      await reopen(egMgr, s.householdId, randomUUID(), eg).expect(404);
      expect(await hh(s.householdId)).toMatchObject({ status: 'waiting_list' });
    });

    it('refuses a family that is not waiting', async () => {
      const [pending, active, denied] = [await seed(), await seed(), await seed()];
      await approve(mgr, active.items.application!).expect(201);
      await decide(mgr, denied.items.application!, { decision: 'deny', reason: 'criteria' }).expect(201);
      for (const x of [pending, active, denied]) expect((await reopen(mgr, x.householdId).expect(409)).body.error).toBe('not_on_waiting_list');
      // the same key replays the stored answer; a second press finds the family already back in review
      const s = await waiting();
      const key = randomUUID();
      const first = await reopen(mgr, s.householdId, key).expect(201);
      expect((await reopen(mgr, s.householdId, key).expect(201)).body).toEqual(first.body);
      expect((await reopen(mgr, s.householdId).expect(409)).body.error).toBe('not_on_waiting_list');
      expect((await itemsOf(s.householdId)).filter((i) => i.status === 'open').map((i) => i.id)).toEqual([first.body.id]);
    });

    it('two approvers at once: one reopens it, the other is told it is no longer waiting', async () => {
      const s = await waiting();
      const res = await Promise.all([reopen(mgr, s.householdId), reopen(mgr2, s.householdId)]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(res.find((r) => r.status === 409)!.body.error).toBe('not_on_waiting_list');
      expect((await itemsOf(s.householdId)).map((i) => i.status).sort()).toEqual(['done', 'open']);
    });

    it('the old decision cannot be undone once the family was reviewed again', async () => {
      // every program "Not now" and sent: neither decision has an enrolment to tell them apart
      const s = await seed();
      await h.admin(`insert into program_fit_decisions (household_id, program_id, country_id, decision, reason, submitted_at) values ($1,$2,$3,'not_now','no_funding',now())`, [s.householdId, p1, gz]);
      await wait(mgr, s.items.application!, []).expect(201);
      const again = await reopen(mgr, s.householdId).expect(201);
      expect((await undo(s.items.application!).expect(409)).body.error).toBe('changed_since');
      await wait(mgr, again.body.id, []).expect(201);
      expect((await undo(s.items.application!).expect(409)).body.error).toBe('changed_since');
      expect(await hh(s.householdId)).toMatchObject({ status: 'waiting_list' });
      expect((await itemsOf(s.householdId)).map((i) => i.status)).toEqual(['done', 'done']);
    });

    it('the new decision can still be undone the same day', async () => {
      const s = await waiting();
      const again = await reopen(mgr, s.householdId).expect(201);
      await wait(mgr, again.body.id).expect(201);
      await undo(again.body.id).expect(201);
      expect(await hh(s.householdId)).toMatchObject({ status: 'pending_review' });
      expect(await enrollments(s.householdId)).toEqual([]);
    });
  });

  describe('possible duplicates of an application', () => {
    type Hit = { householdId: string; countryId: string; refCode: string | null; status: string; personName: string; matchedOn: string };
    const dups = (s: Session, id: string, country = gz) => h.get(`/api/review/${id}/duplicates`, s).set('x-country-id', country);
    const hits = async (id: string, s: Session = mgr) => (await dups(s, id).expect(200)).body.items as Hit[];
    const phone = async (personId: string, e164: string) => {
      await h.admin(`insert into phone_numbers (e164) values ($1) on conflict (e164) do nothing`, [e164]);
      await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) select p.country_id, p.id, n.id, 'own' from persons p, phone_numbers n where p.id = $1 and n.e164 = $2`, [personId, e164]);
    };
    const idHash = (personId: string, hash: string) => h.admin(`update persons set id_hmac = decode($2, 'hex') where id = $1`, [personId, hash]);
    const newHash = () => randomUUID().replaceAll('-', '');
    const link = (a: string, b: string, reason: string) => h.admin(`insert into household_links (country_id, household_id, linked_household_id, reason) values ($1,$2,$3,$4)`, [gz, a, b, reason]);
    let nextPhone = 599200000;
    const newPhone = () => `+970${(nextPhone += 1)}`;

    it('same phone only', async () => {
      const [a, b] = [await seed(), await seed()];
      const n = newPhone();
      for (const x of [a, b]) await phone(x.personId, n);
      expect(await hits(b.items.application!)).toEqual([{ householdId: a.householdId, countryId: gz, refCode: null, status: 'pending_review', personName: expect.any(String), matchedOn: 'phone' }]);
    });

    it('the family itself is never listed, and no two units split from one application match on a shared phone', async () => {
      const units = [await seed(), await seed(), await seed()];
      const n = newPhone();
      for (const u of units) await phone(u.personId, n);
      // the extra units are linked to the main one only, as intake writes them
      await link(units[1]!.householdId, units[0]!.householdId, 'married_child');
      await link(units[2]!.householdId, units[0]!.householdId, 'parents');
      for (const u of units) expect(await hits(u.items.application!)).toEqual([]);
    });

    it('a family linked as same home still matches on the phone', async () => {
      const [a, b] = [await seed(), await seed()];
      const n = newPhone();
      for (const x of [a, b]) await phone(x.personId, n);
      await link(a.householdId, b.householdId, 'same_home');
      expect((await hits(b.items.application!)).map((x) => [x.householdId, x.matchedOn])).toEqual([[a.householdId, 'phone']]);
      expect((await hits(a.items.application!)).map((x) => [x.householdId, x.matchedOn])).toEqual([[b.householdId, 'phone']]);
    });

    it('a split-off unit with the same ID is still listed', async () => {
      const [main, extra] = [await seed(), await seed()];
      const hash = newHash();
      for (const x of [main, extra]) await idHash(x.personId, hash);
      await link(extra.householdId, main.householdId, 'relative');
      expect((await hits(main.items.application!)).map((x) => [x.householdId, x.matchedOn])).toEqual([[extra.householdId, 'id']]);
    });

    it('no match gives an empty list', async () => {
      const s = await seed();
      await phone(s.personId, newPhone());
      await idHash(s.personId, newHash());
      // a person without a date of birth is not compared by name
      const [x, y] = [await seed(), await seed()];
      await h.admin(`update persons set name_en = 'No Birth Date', dob = null where id = any ($1::uuid[])`, [[x.personId, y.personId]]);
      for (const f of [s, x]) expect((await dups(mgr, f.items.application!).expect(200)).body).toEqual({ items: [] });
    });

    it('a match in another country shows only to someone who holds beneficiaries there', async () => {
      const [here, there] = [await seed(), await seed({ country: eg })];
      const hash = newHash();
      for (const x of [here, there]) await idHash(x.personId, hash);
      const wide = await h.login(await h.newUser([[gz, 'country_manager'], [eg, 'view_only']]));
      // works in Egypt, but may not read families there
      const zakatThere = await h.login(await h.newUser([[gz, 'country_manager'], [eg, 'sharia_reviewer']]));
      expect((await hits(here.items.application!, wide)).map((x) => [x.householdId, x.countryId])).toEqual([[there.householdId, eg]]);
      for (const s of [mgr, zakatThere]) expect(await hits(here.items.application!, s)).toEqual([]);
    });

    it('an earlier denied application is listed with its status', async () => {
      const [old, now] = [await seed(), await seed()];
      await h.admin(`update persons set name_en = 'Denied Before', name_ar = null where id = any ($1::uuid[])`, [[old.personId, now.personId]]);
      await decide(mgr, old.items.application!, { decision: 'deny', reason: 'criteria' }).expect(201);
      expect(await hits(now.items.application!)).toEqual([{ householdId: old.householdId, countryId: gz, refCode: null, status: 'denied', personName: 'Denied Before', matchedOn: 'name_dob' }]);
    });

    it('another country 404; without beneficiaries 403; a zakat item 422 wrong_kind', async () => {
      const s = await seed({ kinds: ['application', 'zakat_review'] });
      await dups(egMgr, s.items.application!, eg).expect(404);
      await dups(mgr, randomUUID()).expect(404);
      expect((await dups(sharia, s.items.application!).expect(403)).body.error).toBe('permission_denied');
      expect((await dups(mgr, s.items.zakat_review!).expect(422)).body.error).toBe('wrong_kind');
    });
  });

  describe('listing', () => {
    it('listOpenApplications: the oldest open applications of the chosen countries, with the head name and waiting days', async () => {
      const old = await seed({ createdAt: '2000-01-01T00:00:00Z' });
      const newer = await seed({ createdAt: '2000-01-02T00:00:00Z' });
      await seed({ createdAt: '2000-01-03T00:00:00Z', kinds: ['missing_documents'] }); // not an application
      await seed({ createdAt: '2000-01-01T00:00:00Z', country: eg }); // another country
      const svc = h.app.get(ReviewService, { strict: false });
      const ctx = { userId: mgrId, countryIds: [gz, eg], requestId: randomUUID() };
      const rows = await svc.listOpenApplications(ctx, [gz], 2);
      expect(rows.map((r) => r.id)).toEqual([old.items.application, newer.items.application]);
      expect(rows[0]).toMatchObject({ source: 'staff', people: 1, assignedTo: null });
      expect(rows[0]!.name).toMatch(/^Seed /);
      expect(rows[0]!.waitingDays).toBeGreaterThan(9000);
      // rows of a country outside the session's scope never come back, whatever the caller asks for
      expect(await svc.listOpenApplications({ ...ctx, countryIds: [gz] }, [eg], 5)).toEqual([]);
    });

    it('open is oldest first and done is newest first, with composite cursors that lose and repeat nothing', async () => {
      const a = await seed({ createdAt: '2020-01-01T00:00:00Z', kinds: ['missing_documents'] });
      const b = await seed({ createdAt: '2020-01-02T00:00:00Z', kinds: ['missing_documents'] });
      const c = await seed({ createdAt: '2020-01-03T00:00:00Z', kinds: ['missing_documents'] });
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 20; i += 1) {
        const res: { body: { items: Item[]; nextCursor: string | null } } = await list(mgr, `?kind=missing_documents&limit=1${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        seen.push(...res.body.items.map((x) => x.id));
        cursor = res.body.nextCursor;
        if (!cursor) break;
      }
      const mine = seen.filter((id) => [a, b, c].some((x) => x.items.missing_documents === id));
      expect(mine).toEqual([a.items.missing_documents, b.items.missing_documents, c.items.missing_documents]);
      expect(new Set(seen).size).toBe(seen.length);

      // done: newest decided first
      const d1 = await seed();
      const d2 = await seed();
      await decide(mgr, d1.items.application!, { decision: 'deny', reason: 'criteria' }).expect(201);
      await decide(mgr, d2.items.application!, { decision: 'deny', reason: 'criteria' }).expect(201);
      const done = (await list(mgr, '?view=done&kind=application&limit=200').expect(200)).body.items as Item[];
      expect(done.findIndex((x) => x.id === d2.items.application)).toBeLessThan(done.findIndex((x) => x.id === d1.items.application));
      const page1 = (await list(mgr, '?view=done&kind=application&limit=1').expect(200)).body;
      expect(page1.items[0].id).toBe(d2.items.application);
      const page2 = (await list(mgr, `?view=done&kind=application&limit=1&cursor=${page1.nextCursor}`).expect(200)).body;
      expect(page2.items[0].id).toBe(d1.items.application);
      expect(done.every((x) => x.status === 'done')).toBe(true);
    });

    it('filters by since and mine; rejects a bad cursor and bad parameters (422)', async () => {
      const old = await seed({ createdAt: '2019-05-05T00:00:00Z', kinds: ['missing_documents'] });
      const recent = (await list(mgr, '?kind=missing_documents&since=2019-06-01T00:00:00Z&limit=200').expect(200)).body.items as Item[];
      expect(recent.some((x) => x.id === old.items.missing_documents)).toBe(false);
      expect(recent.length).toBeGreaterThan(0);
      const [own] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id) values ($1,'pending_review','two_parents','staff','ar',$2) returning id`, [gz, mgrId]);
      const [mineItem] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, own!.id]);
      const mine = (await list(mgr, '?mine=true&limit=200').expect(200)).body.items as Item[];
      expect(mine.map((x) => x.id)).toEqual([mineItem!.id]);
      await list(mgr, '?cursor=!!!').expect(422);
      await list(mgr, '?view=sideways').expect(422);
      await list(mgr, '?kind=other').expect(422);
      await list(mgr, '?since=yesterday').expect(422);
    });

    it('shows the item with the household and head; another country sees nothing', async () => {
      const s = await seed({ kinds: ['application'] });
      const items = (await list(mgr, '?kind=application&limit=200').expect(200)).body.items as Array<Item & { household: { head: { nameEn: string } } }>;
      const it = items.find((x) => x.id === s.items.application)!;
      expect(it).toMatchObject({ kind: 'application', status: 'open', person: null, household: { id: s.householdId, status: 'pending_review', refCode: null } });
      expect(it.household.head.nameEn).toMatch(/^Seed /);
      const other = (await h.get('/api/review?limit=200', egMgr).set('x-country-id', eg).expect(200)).body.items as Item[];
      expect(other.some((x) => x.id === s.items.application)).toBe(false);
      await h.get('/api/review', egMgr).set('x-country-id', gz).expect(403);
    });

    it('a Sharia Reviewer sees only zakat_review items; View Only and Case Worker never see them', async () => {
      const s = await seed({ kinds: ['application', 'zakat_review', 'safeguarding_visit', 'missing_documents'] });
      const kinds = async (x: Session) => [...new Set(((await list(x, '?limit=200').expect(200)).body.items as Item[]).filter((i) => i.household.id === s.householdId).map((i) => i.kind))].sort();
      expect(await kinds(sharia)).toEqual(['zakat_review']);
      expect(await kinds(mgr)).toEqual(['application', 'missing_documents', 'safeguarding_visit', 'zakat_review']);
      expect(await kinds(intakeW)).toEqual(['application', 'missing_documents', 'safeguarding_visit']);
      expect(await kinds(viewer)).toEqual(['application', 'missing_documents', 'safeguarding_visit']);
      expect((await list(sharia, '?kind=application').expect(200)).body.items).toEqual([]);
      expect((await list(intakeW, '?kind=zakat_review').expect(200)).body.items).toEqual([]);
    });
  });

  describe('wiring: where the review items come from', () => {
    it('intake opens an application item per unit and nothing else for a plain family', async () => {
      const ids = await submitIntake(intakeW, form({ papers: true }));
      const items = (await itemsOf(ids[0]!)).filter((i) => i.kind !== 'zakat_review');
      expect(items).toEqual([expect.objectContaining({ kind: 'application', status: 'open' })]);
    });

    it('intake with a required document marked missing opens a missing_documents item and a missing slot', async () => {
      const birth = await typeId('Birth Certificate');
      const ids = await submitIntake(intakeW, form({ papers: true, missing: [{ personKey: 'kid', documentTypeId: birth, reason: 'lost' }] }));
      expect((await itemsOf(ids[0]!)).map((i) => i.kind).filter((k) => k !== 'zakat_review')).toEqual(['application', 'missing_documents']);
      const docs = await h.admin<{ status: string; missing_reason: string; area: string }>(`select status, missing_reason, area from documents where household_id = $1 and status = 'missing'`, [ids[0]]);
      expect(docs).toEqual([{ status: 'missing', missing_reason: 'lost', area: 'general' }]);
    });

    it('intake refuses a medical or unknown document type, and an unknown person, for a missing document (422)', async () => {
      const medical = await typeId('Surgical Records');
      const d = await inGz(h.post('/api/intake/drafts', intakeW, {})).expect(201);
      await inGz(h.put(`/api/intake/drafts/${d.body.id}`, intakeW, { payload: form({ missing: [{ personKey: 'kid', documentTypeId: medical, reason: 'lost' }] }) })).expect(200);
      expect((await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, intakeW, {})).set('Idempotency-Key', randomUUID()).expect(422)).body.error).toBe('invalid_document_type');
      await inGz(h.put(`/api/intake/drafts/${d.body.id}`, intakeW, { payload: form({ missing: [{ personKey: 'nobody', documentTypeId: await typeId('Birth Certificate'), reason: 'lost' }] }) })).expect(200);
      await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, intakeW, {})).set('Idempotency-Key', randomUUID()).expect(422);
    });

    it('marking a general document missing opens or reuses the household missing_documents item; a medical one opens none; uploading the last one closes it', async () => {
      const s = await seed({ kinds: [] });
      const [med] = await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant') returning user_id`, [intakeWId, gz]);
      expect(med).toBeTruthy();
      const visa = await typeId('Visa Document');
      const lease = await typeId('Lease Agreement');
      const open = () => h.admin<{ id: string }>(`select id from review_items where household_id = $1 and kind = 'missing_documents' and status = 'open'`, [s.householdId]);
      // a medical document marked missing leaves the queue alone (the queue is read without `medical`)
      await inGz(h.post(`/api/persons/${s.personId}/documents/missing`, intakeW, { documentTypeId: await typeId('Surgical Records'), reason: 'lost' })).expect(201);
      expect(await open()).toEqual([]);
      const a = await inGz(h.post(`/api/persons/${s.personId}/documents/missing`, intakeW, { documentTypeId: visa, reason: 'lost' })).expect(201);
      const first = await open();
      expect(first).toHaveLength(1);
      const b = await inGz(h.post(`/api/persons/${s.personId}/documents/missing`, intakeW, { documentTypeId: lease, reason: 'lost' })).expect(201);
      expect(await open()).toEqual(first); // reused, not duplicated
      // fill both slots: the item closes with the last one
      for (const [doc, type] of [[a.body.documentId, visa], [b.body.documentId, lease]] as const) {
        const up = await inGz(h.post(`/api/persons/${s.personId}/documents`, intakeW, { documentTypeId: type, contentType: 'image/png', size: 4 })).expect(201);
        expect(up.body.documentId).toBe(doc);
        h.files.put(`docs/${gz}/${s.personId}/${doc}`, Buffer.alloc(4, 1));
        expect(await open()).toHaveLength(1);
        await inGz(h.post(`/api/documents/${doc}/confirm`, intakeW)).expect(201);
      }
      expect(await open()).toEqual([]);
      const [done] = await h.admin<{ status: string; decision: unknown }>(`select status, decision from review_items where id = $1`, [first[0]!.id]);
      expect(done).toEqual({ status: 'done', decision: { auto: 'documents_complete' } });
      await h.admin(`delete from user_permission_overrides where user_id = $1`, [intakeWId]);
    });

    it('a needs_review assessment opens one zakat_review item per person, however many times they are assessed', async () => {
      const s = await seed({ kinds: [] });
      const unsure = { muslim: 'unsure', sayyid: 'no' };
      const assess = () => inGz(h.post(`/api/persons/${s.personId}/assessments`, intakeW, { answers: unsure, kind: 'change' })).expect(201);
      const res = await assess();
      expect(res.body.outcome).toBe('needs_review');
      const second = await assess();
      const items = await h.admin<{ kind: string; status: string; person_id: string; assessment_id: string }>(`select kind, status, person_id, assessment_id from review_items where household_id = $1`, [s.householdId]);
      expect(items).toEqual([{ kind: 'zakat_review', status: 'open', person_id: s.personId, assessment_id: expect.any(String) }]);
      expect(items[0]!.assessment_id).toBe(second.body.assessmentId); // the reused item follows the newest assessment
      expect(res.body.assessmentId).not.toBe(second.body.assessmentId);
    });

    it('the households list shows current enrollments as programs and filters by programId', async () => {
      const mkProgram = async () => {
        const [x] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,'x','x') returning id`, [`L-${randomUUID().slice(0, 6)}`]);
        await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [x!.id, gz]);
        return x!.id;
      };
      const [q1, q2] = [await mkProgram(), await mkProgram()]; // this list is shared with the approvals above, so it uses programs of its own
      const s = await seed();
      await approve(mgr, s.items.application!, [q1]).expect(201);
      const t = await seed();
      await approve(mgr, t.items.application!, [q2]).expect(201);
      const u = await seed();
      await decide(mgr, u.items.application!, { decision: 'waiting_list', programIds: [q1], meeting: MEETING }).expect(201);
      const rows = async (qs: string) => (await inGz(h.get(`/api/households?limit=200${qs}`, mgr)).expect(200)).body.items as Array<{ id: string; programs: Array<{ id: string; status: string }> }>;
      const onP1 = await rows(`&programId=${q1}`);
      expect(onP1.map((r) => r.id).sort()).toEqual([s.householdId, u.householdId].sort());
      expect(onP1.find((r) => r.id === s.householdId)!.programs).toEqual([{ id: q1, status: 'active' }]);
      expect(onP1.find((r) => r.id === u.householdId)!.programs).toEqual([{ id: q1, status: 'waiting_list' }]);
      expect((await rows(`&programId=${q2}`)).map((r) => r.id)).toEqual([t.householdId]);
      expect(await rows(`&programId=${randomUUID()}`)).toEqual([]);
      // an ended enrollment no longer counts
      await h.admin(`update enrollments set status = 'ended' where household_id = $1`, [t.householdId]);
      expect(await rows(`&programId=${q2}`)).toEqual([]);
    });
  });

  describe('zakat review', () => {
    const settings = () =>
      h.admin(`insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
               values (null, 87.48, 612.36, 'gold', 'global', false, 12, 'follow_guardian', 'r', 'ref')`);

    it('with no settings in force a reviewer cannot make anyone eligible (422 no_settings), but may decide a not-eligible outcome (Review Focus 2)', async () => {
      const ids = await submitIntake(intakeW, form());
      const [one, two] = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'zakat_review');
      const res = await inGz(h.post(`/api/review/${one!.id}/zakat`, sharia, { outcome: 'eligible', reason: 'checked' })).expect(422);
      expect(res.body.error).toBe('no_settings');
      expect((await h.admin(`select 1 from assessment_reviews where review_item_id = $1`, [one!.id])).length).toBe(0);
      expect((await h.admin<{ status: string }>(`select status from review_items where id = $1`, [one!.id]))[0]!.status).toBe('open');
      const ok = await inGz(h.post(`/api/review/${two!.id}/zakat`, sharia, { outcome: 'not_eligible_non_muslim', reason: 'checked' })).expect(201);
      expect(ok.body.determination.status).toBe('not_eligible_non_muslim');
    });

    it('an eligible decision under ad hoc settings still ends (12 months), and a decision on a superseded assessment is 409 stale_assessment', async () => {
      await h.admin(`insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
                     values ($1, 87.48, 612.36, 'gold', 'global', false, null, 'follow_guardian', 'r', 'adhoc')`, [gz]);
      const ids = await submitIntake(intakeW, form());
      const [one, two] = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'zakat_review');
      // a staff reassessment that is still needs_review: the item is reused and follows it, so it can still be decided
      const re = await inGz(h.post(`/api/persons/${two!.person_id}/assessments`, intakeW, { answers: { muslim: 'unsure', sayyid: 'no' }, kind: 'change' })).expect(201);
      expect(re.body.outcome).toBe('needs_review');
      expect((await h.admin<{ assessment_id: string; status: string }>(`select assessment_id, status from review_items where id = $1`, [two!.id]))[0]).toEqual({ assessment_id: re.body.assessmentId, status: 'open' });
      // an assessment written behind the item's back (not through the service) makes a decision on it stale
      await h.admin(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{"muslim":"unsure","sayyid":"no"}'::jsonb,'needs_review','{x}','change')`, [gz, two!.person_id]);
      expect((await inGz(h.post(`/api/review/${two!.id}/zakat`, sharia, { outcome: 'eligible', reason: 'x' })).expect(409)).body.error).toBe('stale_assessment');
      await inGz(h.post(`/api/review/${one!.id}/zakat`, sharia, { outcome: 'eligible', reason: 'x' })).expect(201);
      const [d] = await h.admin<{ ok: boolean }>(`select (valid_to between now() + interval '364 days' and now() + interval '367 days') as ok from zakat_eligibility_determinations where person_id = $1 order by valid_from desc limit 1`, [one!.person_id]);
      expect(d!.ok).toBe(true);
    });

    it('I4: locks the person before the item (the daily recheck order) and checks staleness under the person lock', async () => {
      const ids = await submitIntake(intakeW, form());
      const item = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'zakat_review')[0]!;
      const c = new pg.Client({ connectionString: h.db.url });
      await c.connect();
      try {
        // act as app.write_recheck does: person lock first
        await c.query('begin');
        await c.query('select 1 from persons where id = $1 for update', [item.person_id]);
        // only waits blocked by this side connection count (the API's own connections run as app_api through SET ROLE, so usename cannot tell them apart)
        const pending = inGz(h.post(`/api/review/${item.id}/zakat`, sharia, { outcome: 'not_eligible_non_muslim', reason: 'x' })).then((r) => r);
        const deadline = Date.now() + 20_000;
        for (;;) {
          const w = await c.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database() and pg_backend_pid() = any (pg_blocking_pids(pid))`);
          if (w.rows[0]!.n > 0) break;
          if (Date.now() > deadline) throw new Error('the decision never waited on the person lock');
          await new Promise((r) => setTimeout(r, 50));
        }
        // the decision waits on the person and has not taken the item: the recheck can still update it (no deadlock)
        await c.query('select 1 from review_items where id = $1 for update nowait', [item.id]);
        await c.query(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind)
                       values ($1, $2, '{"muslim":"unsure","sayyid":"no"}'::jsonb, 'needs_review', '{x}', 'recheck')`, [gz, item.person_id]);
        await c.query('commit');
        const res = await pending;
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('stale_assessment');
      } finally {
        await c.end();
      }
    });

    it('R1: concurrent reviews of an adult and the child who follows them in one household do not deadlock (no 40P01, both succeed)', async () => {
      await settings();
      const ids = await submitIntake(intakeW, form());
      const kid = (await h.admin<{ id: string }>(
        `select r.id from review_items r join persons p on p.id = r.person_id where r.household_id = $1 and r.kind = 'zakat_review' and p.role_in_household = 'child'`, [ids[0]]))[0]!;
      const c = new pg.Client({ connectionString: h.db.url });
      await c.connect();
      try {
        // A side connection holds the household row (NO KEY UPDATE conflicts with FOR UPDATE but not with FK checks): the child's decision must not wait on it.
        await c.query('begin');
        await c.query('select 1 from households where id = $1 for no key update', [ids[0]]);
        const solo = await Promise.race([
          inGz(h.post(`/api/review/${kid.id}/zakat`, sharia, { outcome: 'not_eligible_nisab', reason: 'child' })).then((r) => r.status),
          new Promise<string>((r) => setTimeout(() => r('blocked on the household lock'), 15_000)),
        ]);
        expect(solo).toBe(201);
        await c.query('commit');
      } finally {
        await c.end();
      }
      // And the pair together on a fresh household: the adult's decision rechecks the child, the child's decision runs alongside.
      const ids2 = await submitIntake(intakeW, form());
      const rows2 = await h.admin<{ id: string; role: string }>(
        `select r.id, p.role_in_household as role from review_items r join persons p on p.id = r.person_id where r.household_id = $1 and r.kind = 'zakat_review'`, [ids2[0]]);
      const adultItem = rows2.find((r) => r.role === 'head')!;
      const kidItem = rows2.find((r) => r.role === 'child')!;
      const [ra, rk] = await Promise.all([
        inGz(h.post(`/api/review/${adultItem.id}/zakat`, sharia, { outcome: 'not_eligible_nisab', reason: 'adult' })),
        inGz(h.post(`/api/review/${kidItem.id}/zakat`, sharia, { outcome: 'not_eligible_nisab', reason: 'child' })),
      ]);
      expect([ra.status, rk.status]).toEqual([201, 201]);
    });

    it('a Sharia Reviewer decides a zakat_review item: a new determination, linked through assessment_reviews, valid for the settings reassess months', async () => {
      const ids = await submitIntake(intakeW, form());
      const item = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'zakat_review')[0]!;
      expect((await h.admin<{ status: string }>(`select status from review_items where id = $1`, [item.id]))[0]!.status).toBe('open');
      await settings(); // the reviewer's determination follows the settings in force when they decide
      const body = { outcome: 'eligible', reason: 'Verified by interview' };
      // a Case Worker is refused; so is any decision on a non-zakat item
      await inGz(h.post(`/api/review/${item.id}/zakat`, intakeW, body)).expect(403);
      await inGz(h.post(`/api/review/${item.id}/zakat`, sharia, { outcome: 'needs_review', reason: 'x' })).expect(422);
      await inGz(h.post(`/api/review/${item.id}/zakat`, sharia, { outcome: 'eligible' })).expect(422);
      const app = (await itemsOf(ids[0]!)).find((i) => i.kind === 'application')!;
      expect((await inGz(h.post(`/api/review/${app.id}/zakat`, sharia, body)).expect(422)).body.error).toBe('wrong_kind');

      const res = await inGz(h.post(`/api/review/${item.id}/zakat`, sharia, body)).expect(201);
      expect(res.body).toMatchObject({ id: item.id, status: 'done', determination: { status: 'eligible', reason: 'sharia_review', expired: false } });
      const [det] = await h.admin<{ status: string; ok: boolean; assessment_id: string }>(
        `select status, (valid_to between now() + interval '364 days' and now() + interval '367 days') as ok, assessment_id
         from zakat_eligibility_determinations where person_id = $1 order by valid_from desc limit 1`, [item.person_id]);
      expect(det).toMatchObject({ status: 'eligible', ok: true });
      const [review] = await h.admin<{ decision: string; reason: string; decision_assessment_id: string; decided_by: string }>(`select decision, reason, decision_assessment_id, decided_by from assessment_reviews where review_item_id = $1`, [item.id]);
      expect(review).toMatchObject({ decision: 'eligible', reason: 'Verified by interview', decision_assessment_id: det!.assessment_id });
      const [a] = await h.admin<{ outcome: string; change_reason_kind: string; change_detail: string }>(`select outcome, change_reason_kind, change_detail from zakat_assessments where id = $1`, [det!.assessment_id]);
      expect(a).toEqual({ outcome: 'eligible', change_reason_kind: 'change', change_detail: 'Verified by interview' });
      // exactly one determination is open for the person, and it is the new one
      expect((await h.admin(`select 1 from zakat_eligibility_determinations where person_id = $1 and valid_to is null`, [item.person_id])).length).toBe(0);
      expect((await inGz(h.post(`/api/review/${item.id}/zakat`, sharia, body)).expect(409)).body.error).toBe('already_decided');
      const done = (await list(sharia, '?view=done&limit=200').expect(200)).body.items as Item[];
      expect(done.find((x) => x.id === item.id)).toMatchObject({ kind: 'zakat_review', status: 'done' });
    });

    it('an open zakat_review item is closed (superseded) when a later assessment is not needs_review, and can be decided after a reused reassessment', async () => {
      const ids = await submitIntake(intakeW, form());
      // the two adults (a child follows its guardian, so a direct answer would not decide its outcome)
      const items = await h.admin<{ id: string; person_id: string }>(
        `select r.id, r.person_id from review_items r join persons p on p.id = r.person_id where r.household_id = $1 and r.kind = 'zakat_review' and p.role_in_household <> 'child' order by p.created_at, p.id`, [ids[0]]);
      const target = items[0]!;
      // reused item still decidable after a reassessment (still needs_review)
      const again = await inGz(h.post(`/api/persons/${target.person_id}/assessments`, intakeW, { answers: { muslim: 'unsure', sayyid: 'no' }, kind: 'change' })).expect(201);
      expect(again.body.outcome).toBe('needs_review');
      // a later definite assessment settles the item of the other person
      // (the engine needs a gold price in force before it gives any definite outcome)
      await h.admin(`insert into rates (rate_date, currency, country_id, usd_per_unit, source, status) values (((now() at time zone 'utc')::date - 1), 'XAU', null, 60, 'feed', 'confirmed')`);
      const other = items[1]!;
      const def = await inGz(h.post(`/api/persons/${other.person_id}/assessments`, intakeW, { answers: { muslim: 'no', sayyid: 'no' }, kind: 'change' })).expect(201);
      expect(def.body.outcome).toBe('not_eligible_non_muslim');
      const [row] = await h.admin<{ status: string; decision: unknown; decided_at: Date | null }>(`select status, decision, decided_at from review_items where id = $1`, [other.id]);
      expect(row).toMatchObject({ status: 'done', decision: { auto: 'superseded', assessmentId: def.body.assessmentId } });
      expect(row!.decided_at).toBeTruthy();
      expect((await inGz(h.post(`/api/review/${other.id}/zakat`, sharia, { outcome: 'eligible', reason: 'x' })).expect(409)).body.error).toBe('already_decided');
      await inGz(h.post(`/api/review/${target.id}/zakat`, sharia, { outcome: 'not_eligible_nisab', reason: 'checked' })).expect(201);
    });

    it('the person who created the intake does not decide its zakat review either (own_intake)', async () => {
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'zakat_review','grant')`, [intakeWId, gz]);
      const ids = await submitIntake(intakeW, form({ unsure: true }));
      const item = (await itemsOf(ids[0]!)).filter((i) => i.kind === 'zakat_review')[0]!;
      const res = await inGz(h.post(`/api/review/${item.id}/zakat`, intakeW, { outcome: 'eligible', reason: 'mine' })).expect(403);
      expect(res.body.error).toBe('own_intake');
      await inGz(h.post(`/api/review/${item.id}/zakat`, sharia, { outcome: 'not_eligible_nisab', reason: 'checked' })).expect(201);
      await h.admin(`delete from user_permission_overrides where user_id = $1`, [intakeWId]);
      expect(mgrId).toBeTruthy();
    });
  });
});

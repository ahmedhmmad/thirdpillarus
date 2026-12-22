import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('automatic tagging on save', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const medic = async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [u.id, gz]);
    return h.login(u);
  };
  const family = async () => {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','two_parents','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1980-01-01','male') returning id`, [gz, hh!.id]);
    return { householdId: hh!.id, personId: p!.id };
  };
  const evacFamily2 = async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated) values ($1,$2,'{"Burns"}','urgent',true)`, [gz, f.personId]);
    return f;
  };
  const tagsOf = async (personId: string) =>
    (await h.admin<{ key: string }>(`select t.key from person_tags pt join tags t on t.id = pt.tag_id where pt.person_id = $1 order by t.key`, [personId])).map((r) => r.key);

  it('evacuee without date gets no evacuee tag', async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated) values ($1,$2,'{"Burns"}','urgent',true)`, [gz, f.personId]);
    await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { nameEn: 'Saved' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([]);
  });

  it('adding evacuatedOn 3 months ago → New Medical Evacuee', async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated, evacuated_on)
                   values ($1,$2,'{"Burns"}','urgent',true, (now() at time zone 'utc')::date - interval '3 months')`, [gz, f.personId]);
    await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { nameEn: 'Saved' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['new_medical_evacuee']);
    const hist = await h.admin(`select removed_on from person_tag_history where person_id = $1`, [f.personId]);
    expect(hist).toEqual([{ removed_on: null }]);
  });

  it('a save by staff without medical keeps medical tags and still applies the others', async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency) values ($1,$2,'{"Cancer"}','urgent')`, [gz, f.personId]);
    await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { nameEn: 'Saved' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['cancer_patient']);
    const plain = await h.login(await h.newUser([[gz, 'case_worker']]));
    await inGz(h.patch(`/api/persons/${f.personId}`, plain, { gender: 'female', maritalStatus: 'widowed' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['cancer_patient', 'widow']);
  });

  it('retag does not touch enrollments', async () => {
    const f = await family();
    const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_en, name_ar) values ($1,'Tag prog','برنامج') returning id`, [`t_${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, f.householdId, prog!.id]);
    const before = await h.admin(`select * from enrollments where household_id = $1`, [f.householdId]);
    await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { gender: 'female', maritalStatus: 'widowed' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['widow']);
    expect(await h.admin(`select * from enrollments where household_id = $1`, [f.householdId])).toEqual(before);
  });

  const history = async (personId: string) =>
    h.admin<{ key: string; removed: boolean }>(`select t.key, h.removed_on is not null as removed from person_tag_history h join tags t on t.id = h.tag_id where h.person_id = $1 order by t.key`, [personId]);

  it('a save that removes a tag closes its history row (written by the API under row-level security)', async () => {
    const f = await family();
    const m = await medic();
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { gender: 'female', maritalStatus: 'widowed' })).expect(200);
    expect(await history(f.personId)).toEqual([{ key: 'widow', removed: false }]);
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { maritalStatus: 'married' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([]);
    expect(await history(f.personId)).toEqual([{ key: 'widow', removed: true }]);
  });

  it('a medical save with evacuated but the date cleared removes the evacuee tag', async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated, evacuated_on)
                   values ($1,$2,'{"Burns"}','urgent',true, (now() at time zone 'utc')::date - interval '1 month')`, [gz, f.personId]);
    const m = await medic();
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { nameEn: 'A' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['new_medical_evacuee']);
    await h.admin(`update medical_needs set evacuated_on = null where person_id = $1`, [f.personId]);
    // without medical the date is unknown: the tag stays
    await inGz(h.patch(`/api/persons/${f.personId}`, await h.login(await h.newUser([[gz, 'case_worker']])), { nameEn: 'B' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual(['new_medical_evacuee']);
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { nameEn: 'C' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([]);
  });

  it('a person marked deceased loses every tag, with history closed', async () => {
    const f = await family();
    const m = await medic();
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { gender: 'female', maritalStatus: 'widowed' })).expect(200);
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { deceased: true })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([]);
    expect(await history(f.personId)).toEqual([{ key: 'widow', removed: true }]);
  });

  it('a deactivated tag is removed at the next save', async () => {
    const f = await family();
    const m = await medic();
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const key = `d_${randomUUID().slice(0, 8)}`;
    const t = await h.post('/api/tags', a, { key, nameEn: 'Male', nameAr: 'ذكر', rules: [{ field: 'sex', op: 'is', value: 'male' }] }).expect(201);
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { nameEn: 'A' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([key]);
    await h.patch(`/api/tags/${t.body.id}`, a, { active: false }).expect(200);
    await inGz(h.patch(`/api/persons/${f.personId}`, m, { nameEn: 'B' })).expect(200);
    expect(await tagsOf(f.personId)).toEqual([]);
    expect(await history(f.personId)).toEqual([{ key, removed: true }]);
  });

  describe('profile: tags and "tags changed since enrolment" (C10)', () => {
    const profile = async (householdId: string) => (await inGz(h.get(`/api/households/${householdId}`, await h.login(await h.newUser([[gz, 'view_only']]))))).body as {
      tagsChangedSinceEnrolment: boolean; members: Array<{ id: string; tags: Array<{ key: string; nameEn: string; nameAr: string }> }>;
    };
    const enrol = async (householdId: string, startedOn: string) => {
      const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_en, name_ar) values ($1,'Tag prog','برنامج') returning id`, [`t_${randomUUID().slice(0, 8)}`]);
      await h.admin(`insert into enrollments (country_id, household_id, program_id, status, started_on) values ($1,$2,$3,'active',$4)`, [gz, householdId, prog!.id, startedOn]);
    };

    it('shows a person its tags (names in both languages), to staff without medical', async () => {
      const f = await family();
      await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency) values ($1,$2,'{"Cancer"}','urgent')`, [gz, f.personId]);
      await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { nameEn: 'Saved' })).expect(200);
      const p = await profile(f.householdId);
      expect(p.members.find((m) => m.id === f.personId)!.tags.map((t) => t.key)).toEqual(['cancer_patient']);
      expect(p.members[0]!.tags[0]).toEqual(expect.objectContaining({ nameEn: expect.any(String), nameAr: expect.any(String) }));
      expect(JSON.stringify(p)).not.toContain('Cancer"'); // the answer itself is never in the profile for staff without medical
    });

    it('an enrolment older than the first history row never shows a change', async () => {
      const f = await family();
      await enrol(f.householdId, '2020-01-01');
      await inGz(h.patch(`/api/persons/${f.personId}`, await medic(), { gender: 'female', maritalStatus: 'widowed' })).expect(200);
      expect((await profile(f.householdId)).tagsChangedSinceEnrolment).toBe(false);
    });

    it('a tag change after an enrolment that began after the first history row shows the note', async () => {
      const f = await family();
      const m = await medic();
      await inGz(h.patch(`/api/persons/${f.personId}`, m, { gender: 'female', maritalStatus: 'widowed' })).expect(200);
      await h.admin(`update person_tag_history set added_on = '2026-01-01' where person_id = $1`, [f.personId]);
      await enrol(f.householdId, '2026-02-01');
      expect((await profile(f.householdId)).tagsChangedSinceEnrolment).toBe(false);
      await inGz(h.patch(`/api/persons/${f.personId}`, m, { maritalStatus: 'married' })).expect(200);
      await h.admin(`update person_tag_history set removed_on = '2026-03-01' where person_id = $1 and removed_on is not null`, [f.personId]);
      expect((await profile(f.householdId)).tagsChangedSinceEnrolment).toBe(true);
    });
  });

  it('the profile carries the evacuation date only for a medical reader', async () => {
    const f = await family();
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated) values ($1,$2,'{"Burns"}','urgent',true)`, [gz, f.personId]);
    const as = async (s: Awaited<ReturnType<typeof medic>>) => (await inGz(h.get(`/api/households/${f.householdId}`, s))).body as { medicalNeeds?: Array<{ evacuated: boolean; evacuatedOn: string | null }> };
    expect((await as(await medic())).medicalNeeds).toEqual([expect.objectContaining({ evacuated: true, evacuatedOn: null })]);
    expect((await as(await h.login(await h.newUser([[gz, 'case_worker']])))).medicalNeeds).toBeUndefined();
  });

  describe('profile evacuation edit (PATCH /api/persons/:id/evacuation)', () => {
    const evacFamily = async (on: string | null) => {
      const f = await family();
      await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency, evacuated, evacuated_on) values ($1,$2,'{"Burns"}','urgent',true,$3)`, [gz, f.personId, on]);
      return f;
    };
    const evac = (id: string, s: Awaited<ReturnType<typeof medic>>, body: object) => inGz(h.patch(`/api/persons/${id}/evacuation`, s, body));

    it('adds the missing date, applies the evacuee tag on save and writes an audit row with the date masked', async () => {
      const f = await evacFamily(null);
      const m = await medic();
      await inGz(h.patch(`/api/persons/${f.personId}`, m, { nameEn: 'Saved' })).expect(200);
      expect(await tagsOf(f.personId)).toEqual([]);
      const day = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      await evac(f.personId, m, { evacuated: true, evacuatedOn: day }).expect(200);
      expect(await tagsOf(f.personId)).toEqual(['new_medical_evacuee']);
      const [row] = await h.admin<{ evacuated_on: string }>(`select evacuated_on::text from medical_needs where person_id = $1`, [f.personId]);
      expect(row!.evacuated_on).toBe(day);
      const audit = await h.admin<{ after: Record<string, unknown> }>(`select after from audit_log where table_name = 'medical_needs' and action = 'UPDATE' and row_id = (select id::text from medical_needs where person_id = $1) order by id desc limit 1`, [f.personId]);
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]!.after)).not.toContain(day);
    });

    it('uses the intake rules: Yes needs a date, No takes none, no future date', async () => {
      const f = await evacFamily('2026-01-01');
      const m = await medic();
      expect(JSON.stringify((await evac(f.personId, m, { evacuated: true }).expect(422)).body)).toContain('the evacuation date is required');
      await evac(f.personId, m, { evacuated: false, evacuatedOn: '2026-01-01' }).expect(422);
      await evac(f.personId, m, { evacuated: true, evacuatedOn: '2999-01-01' }).expect(422);
      await evac(f.personId, m, { evacuated: false }).expect(200);
      const [row] = await h.admin(`select evacuated, evacuated_on from medical_needs where person_id = $1`, [f.personId]);
      expect(row).toEqual({ evacuated: false, evacuated_on: null });
    });

    it('needs medical and records_edit; says who can act', async () => {
      const f = await evacFamily(null);
      const plain = await h.login(await h.newUser([[gz, 'case_worker']]));
      const denied = await evac(f.personId, plain, { evacuated: true, evacuatedOn: '2026-01-01' }).expect(403);
      expect(denied.body.error).toBe('medical_forbidden');
      const viewerUser = await h.newUser([[gz, 'view_only']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [viewerUser.id, gz]);
      await evac(f.personId, await h.login(viewerUser), { evacuated: true, evacuatedOn: '2026-01-01' }).expect(403);
    });

    it('a person with no medical needs on file is not found, with a reason', async () => {
      const f = await family();
      const r = await evac(f.personId, await medic(), { evacuated: false }).expect(404);
      expect(r.body.error).toBe('medical_need_not_found');
    });
  });

  it('a tag test by a medical reader says the evacuation date is missing when a months-since-evacuation rule reads it', async () => {
    const f = await evacFamily2();
    const rules = [{ field: 'monthsSinceEvacuation', op: 'at_most', value: 6 }];
    const mu = await h.newUser([[gz, 'country_manager']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [mu.id, gz]);
    const as = async (s: Awaited<ReturnType<typeof h.login>>) => (await h.post('/api/tags/test', s, { personId: f.personId, rules }).expect(200)).body;
    expect((await as(await h.login(mu))).evacuationDateMissing).toBe(true);
    expect((await as(await h.login(await h.newUser([[gz, 'country_manager']])))).evacuationDateMissing).toBeUndefined();
  });
});

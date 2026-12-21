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
});

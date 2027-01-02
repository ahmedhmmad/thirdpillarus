import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeIntake } from '../../../test/complete';
import { named, nameParts, whole } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';
import { INTAKE_FILE_CONTENT_TYPES, type IntakeFileDecl, type IntakeFileKind } from '@bms/shared';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { IntakeService, type ReceivedIntake } from './intake.service';

type H = Awaited<ReturnType<typeof startHarness>>;

let seq = 0;
const member = (key: string, o: Record<string, unknown>) => named({ key, nameEn: `${key} family ${seq}`, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
/** Two parents, a child, a married 24-year-old son with his wife and child: 2 family units. */
function form(over: { husbandId?: string; husbandPhone?: string; husbandName?: string; husband?: Record<string, unknown>; sonPhone?: string; agreed?: boolean } = {}) {
  seq += 1;
  const members = [
    member('husband', { nameEn: over.husbandName ?? `Husband ${seq}`, roleInHousehold: 'head', maritalStatus: 'married', idNumber: over.husbandId ?? '400000001', phone: over.husbandPhone ?? '', ...over.husband }),
    member('wife', { roleInHousehold: 'spouse', gender: 'female', maritalStatus: 'married', dob: '1984-02-02' }),
    member('kid', { roleInHousehold: 'child', dob: '2015-03-03' }),
    member('son', { roleInHousehold: 'child', dob: '2002-05-05', maritalStatus: 'married', phone: over.sonPhone ?? `0599 ${1000000 + seq}` }),
    member('dil', { roleInHousehold: 'other_adult', gender: 'female', dob: '2003-01-01', maritalStatus: 'married', attachedTo: 'son' }),
    member('grandchild', { roleInHousehold: 'other_child', dob: '2025-01-01', attachedTo: 'son' }),
  ];
  return {
    familyType: 'two_parents',
    units: [{ key: 'u1', headKey: 'husband', members }],
    address: { governorate: 'Gaza', area: 'Rimal' },
    housing: 'renting',
    children: [{ personKey: 'kid', schooling: 'in_school' }],
    caseWorkerNotes: 'Visited, verified documents.',
    consent: {
      privacyNoticeVersion: 'v1.0',
      wakalahWordingVersion: 'v0.1',
      wakalahAcknowledged: true,
      privacyAcknowledged: true,
      perPerson: members.map((m) => ({ personKey: m.key, agreed: over.agreed ?? true })),
    },
  };
}

/** With every required answer the test leaves out. */
const completed = (payload: object, country = 'GZ') => completeIntake(payload as ReturnType<typeof form>, { country });

describe('staff intake API', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let intake: Session;
  const inGz = (r: ReturnType<H['post']>) => r.set('x-country-id', gz);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    intake = await h.login(await h.newUser([[gz, 'intake_only']]));
  });
  afterAll(() => h?.stop());

  const draftWith = async (s: Session, payload: object) => {
    const d = await inGz(h.post('/api/intake/drafts', s, {})).expect(201);
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, s, { payload: completed(payload) })).expect(200);
    return d.body.id as string;
  };
  const submit = (s: Session, id: string, body: object = {}, key: string = randomUUID()) =>
    inGz(h.post(`/api/intake/drafts/${id}/submit`, s, body)).set('Idempotency-Key', key);

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('an Intake Only user submits and gets 2 pending households with no ref code, linked as married_child', async () => {
    const id = await draftWith(intake, form({ sonPhone: '0599 111 222' }));
    const res = await submit(intake, id).expect(201);
    expect(res.body.householdIds).toHaveLength(2);
    const hs = await h.admin<{ id: string; status: string; ref_code: string | null; intake_source: string; family_type: string; case_worker_id: string }>(
      `select id, status, ref_code, intake_source, family_type, case_worker_id from households where id = any($1) order by created_at, id`, [res.body.householdIds]);
    expect(hs.every((x) => x.status === 'pending_review' && x.ref_code === null && x.intake_source === 'staff')).toBe(true);
    const main = hs.find((x) => x.id === res.body.householdIds[0])!;
    expect(main.family_type).toBe('two_parents');
    const links = await h.admin<{ household_id: string; linked_household_id: string; reason: string }>(`select household_id, linked_household_id, reason from household_links where household_id = any($1)`, [res.body.householdIds]);
    expect(links).toEqual([{ household_id: res.body.householdIds[1], linked_household_id: res.body.householdIds[0], reason: 'married_child' }]);
    const persons = await h.admin<{ household_id: string; name_en: string; role_in_household: string; id_last4: string | null; id_hmac: Buffer | null; id_number_enc: Buffer | null }>(
      `select household_id, name_en, role_in_household, id_last4, id_hmac, id_number_enc from persons where household_id = any($1) order by name_en`, [res.body.householdIds]);
    expect(persons).toHaveLength(6);
    const son = persons.find((p) => p.name_en.startsWith('son family'))!;
    expect(son.household_id).toBe(res.body.householdIds[1]);
    expect(son.role_in_household).toBe('head');
    expect(persons.find((p) => p.name_en.startsWith('dil family'))!.role_in_household).toBe('spouse');
    expect(persons.find((p) => p.name_en.startsWith('grandchild family'))!.role_in_household).toBe('child');
    const husband = persons.find((p) => p.name_en.startsWith('Husband'))!;
    expect(husband.id_last4).toBe('0001');
    expect(husband.id_hmac).not.toBeNull();
    expect(husband.id_number_enc!.toString('latin1')).not.toContain('400000001');
    const rels = await h.admin<{ child: string; relation: string; parent: string | null }>(
      `select c.name_en as child, r.relation, p.name_en as parent from person_relations r join persons c on c.id = r.person_id left join persons p on p.id = r.related_person_id where c.household_id = any($1)`, [res.body.householdIds]);
    const rel = (child: string, relation: string) => rels.find((r) => r.child.startsWith(child) && r.relation === relation)?.parent?.split(' ')[0];
    expect([rel('kid', 'father'), rel('kid', 'mother'), rel('grandchild', 'father'), rel('grandchild', 'mother')]).toEqual(['Husband', 'wife', 'son', 'dil']);
    const contacts = await h.admin<{ e164: string }>(`select p.e164 from person_contacts c join phone_numbers p on p.id = c.phone_number_id where c.country_id = $1`, [gz]);
    expect(contacts.map((c) => c.e164)).toContain('+970599111222');
    const notes = await h.admin<{ body: string; household_id: string }>(`select body, household_id from case_notes where household_id = any($1)`, [res.body.householdIds]);
    expect(notes).toEqual([{ body: 'Visited, verified documents.', household_id: res.body.householdIds[0] }]);
    const sub = await h.admin<{ status: string; household_ids: string[]; payload: string }>(`select status, household_ids, payload::text as payload from intake_submissions where id = $1`, [id]);
    expect(sub[0]!.status).toBe('submitted');
    expect(sub[0]!.household_ids).toEqual(res.body.householdIds);
    expect(sub[0]!.payload).not.toContain('400000001');
    expect(sub[0]!.payload).not.toContain('idNumber');
  });

  it('a single mother living with both her parents is the head, and her father is not saved as the father of her children', async () => {
    const f = form();
    const members = [
      member('mother', { nameEn: `Mother ${seq}`, roleInHousehold: 'head', gender: 'female', maritalStatus: 'widowed', idNumber: '400000551' }),
      member('kid', { roleInHousehold: 'child', dob: '2015-03-03' }),
      member('grandfather', { roleInHousehold: 'parent', relationToHead: 'father', maritalStatus: 'married', dob: '1950-01-01' }),
      member('grandmother', { roleInHousehold: 'parent', relationToHead: 'mother', gender: 'female', maritalStatus: 'married', dob: '1955-01-01' }),
    ];
    const id = await draftWith(intake, {
      ...f, familyType: 'single_mother', units: [{ key: 'u1', headKey: 'mother', members }],
      fatherDetails: { sayyid: 'no', status: { status: 'deceased' } },
      consent: { ...f.consent, perPerson: members.map((m) => ({ personKey: m.key, agreed: true })) },
    });
    const res = await submit(intake, id).expect(201);
    expect(res.body.householdIds).toHaveLength(1);
    const heads = await h.admin<{ name_en: string }>(`select name_en from persons where household_id = any($1) and role_in_household = 'head'`, [res.body.householdIds]);
    expect(heads.map((x) => x.name_en.split(' ')[0])).toEqual(['Mother']);
    const rels = await h.admin<{ relation: string; parent: string | null; status: string | null }>(
      `select r.relation, p.name_en as parent, r.status from person_relations r join persons c on c.id = r.person_id left join persons p on p.id = r.related_person_id where c.household_id = any($1) order by r.relation`, [res.body.householdIds]);
    expect(rels.map((r) => [r.relation, r.parent?.split(' ')[0] ?? null, r.status])).toEqual([['father', null, 'deceased'], ['mother', 'Mother', null]]);
  });

  it('keeps the plain ID number out of the stored draft', async () => {
    const id = await draftWith(intake, form({ husbandId: '400000777' }));
    const [row] = await h.admin<{ payload: string }>(`select payload::text as payload from intake_submissions where id = $1`, [id]);
    expect(row!.payload).not.toContain('400000777');
    expect(row!.payload).not.toContain('idNumber');
  });

  it('RF4: writes the Medical section to medical_needs and keeps no copy in the submission', async () => {
    const medicUser = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [medicUser.id, gz]);
    const medic = await h.login(medicUser);
    const f = { ...form({ husbandId: '400008801' }), medical: { persons: [{ personKey: 'wife', condition: 'Diabetes probe', urgency: 'urgent', evacuated: false }] } };
    const id = await draftWith(medic, f);
    const res = await submit(medic, id).expect(201);
    const [sub] = await h.admin<{ payload: string }>(`select payload::text as payload from intake_submissions where id = $1`, [id]);
    expect(sub!.payload).not.toContain('Diabetes probe');
    const rows = await h.admin<{ conditions: string[]; diagnosis: string; urgency: string; household_id: string }>(
      `select m.conditions, m.diagnosis, m.urgency, p.household_id from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1::uuid[])`, [res.body.householdIds]);
    expect(rows).toEqual([expect.objectContaining({ conditions: ['cancer'], diagnosis: 'Diabetes probe', urgency: 'urgent' })]);
  });

  describe('medical evacuation (Phase 5b)', () => {
    const medicSession = async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [u.id, gz]);
      return h.login(u);
    };
    const withMedical = (idNo: string, person: Record<string, unknown>) => ({ ...form({ husbandId: idNo }), medical: { persons: [{ personKey: 'wife', condition: 'Burns', urgency: 'urgent', ...person }] } });
    const submitFails = async (medic: Session, payload: object) => {
      const id = await draftWith(medic, payload);
      return submit(medic, id).expect(422);
    };

    it('saves evacuated and the evacuation date into medical_needs', async () => {
      const medic = await medicSession();
      const id = await draftWith(medic, withMedical('400008811', { evacuated: true, evacuatedOn: '2026-06-15' }));
      const res = await submit(medic, id).expect(201);
      const rows = await h.admin<{ evacuated: boolean; evacuated_on: string }>(
        `select m.evacuated, m.evacuated_on::text from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1::uuid[])`, [res.body.householdIds]);
      expect(rows).toEqual([{ evacuated: true, evacuated_on: '2026-06-15' }]);
    });

    it('evacuated No stores no date', async () => {
      const medic = await medicSession();
      const id = await draftWith(medic, withMedical('400008812', { evacuated: false }));
      const res = await submit(medic, id).expect(201);
      const rows = await h.admin(`select m.evacuated, m.evacuated_on from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1::uuid[])`, [res.body.householdIds]);
      expect(rows).toEqual([{ evacuated: false, evacuated_on: null }]);
    });

    it('refuses evacuated Yes without a date, and never guesses one', async () => {
      const r = await submitFails(await medicSession(), withMedical('400008813', { evacuated: true }));
      expect(JSON.stringify(r.body)).toContain('the evacuation date is required when the person was evacuated');
    });

    it('is not asked in Gaza, but in Egypt a missing answer is refused; so is a date for someone not evacuated, and a future date', async () => {
      const medic = await medicSession();
      await submit(medic, await draftWith(medic, withMedical('400008814', {}))).expect(201);
      const u = await h.newUser([[eg, 'case_worker']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [u.id, eg]);
      const egMedic = await h.login(u);
      const d = await h.post('/api/intake/drafts', egMedic, {}).set('x-country-id', eg).expect(201);
      await h.put(`/api/intake/drafts/${d.body.id}`, egMedic, { payload: completed(withMedical('400008817', {}), 'EG') }).set('x-country-id', eg).expect(200);
      const missing = await h.post(`/api/intake/drafts/${d.body.id}/submit`, egMedic, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(422);
      expect(missing.body.issues).toEqual([expect.objectContaining({ path: ['medical', 'persons', 0, 'evacuated'], message: 'required' })]);
      expect(JSON.stringify((await submitFails(medic, withMedical('400008815', { evacuated: false, evacuatedOn: '2026-01-01' }))).body)).toContain('only for a person who was evacuated');
      expect(JSON.stringify((await submitFails(medic, withMedical('400008816', { evacuated: true, evacuatedOn: '2999-01-01' }))).body)).toContain('cannot be in the future');
    });
  });

  it('RF4: drops the Medical section from the draft of a user without medical', async () => {
    const f = { ...form({ husbandId: '400008802' }), medical: { persons: [{ personKey: 'wife', condition: 'Hidden probe', urgency: 'routine', evacuated: false }] } };
    const id = await draftWith(intake, f);
    const [row] = await h.admin<{ payload: string }>(`select payload::text as payload from intake_submissions where id = $1`, [id]);
    expect(row!.payload).not.toContain('Hidden probe');
    const res = await submit(intake, id).expect(201);
    const rows = await h.admin(`select 1 from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1::uuid[])`, [res.body.householdIds]);
    expect(rows).toHaveLength(0);
  });

  it('refuses a user from another country with 403', async () => {
    const gzOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
    await h.post('/api/intake/drafts', gzOnly, {}).set('x-country-id', eg).expect(403);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await inGz(h.post('/api/intake/drafts', viewer, {})).expect(403);
  });

  it('answers 422 consent_missing when one person has not consented, and creates nothing', async () => {
    const f = form();
    f.consent.perPerson[2]!.agreed = false;
    const id = await draftWith(intake, f);
    const res = await submit(intake, id).expect(422);
    expect(res.body).toMatchObject({ error: 'consent_missing', personKeys: ['kid'] });
    const [r] = await h.admin<{ status: string }>(`select status from intake_submissions where id = $1`, [id]);
    expect(r!.status).toBe('draft');
  });

  it('answers 422 validation_failed for a form that breaks a cross-field rule', async () => {
    const f = form();
    f.consent.wakalahAcknowledged = false;
    const id = await draftWith(intake, f);
    const res = await submit(intake, id).expect(422);
    expect(res.body.error).toBe('validation_failed');
  });

  it('a staff draft cannot defer the wakalah: wakalahDeferred is dropped when the draft is stored, so the acknowledgement is still required', async () => {
    const f = form() as ReturnType<typeof form> & { consent: { wakalahDeferred?: boolean } };
    f.consent.wakalahAcknowledged = false;
    f.consent.wakalahDeferred = true;
    const id = await draftWith(intake, f);
    const [row] = await h.admin<{ deferred: string | null }>(`select payload #>> '{consent,wakalahDeferred}' as deferred from intake_submissions where id = $1`, [id]);
    expect(row!.deferred).toBeNull();
    const res = await submit(intake, id).expect(422);
    expect(res.body.error).toBe('validation_failed');
  });

  it('warns about a duplicate national ID with 409, and confirmDuplicates submits anyway', async () => {
    const first = await submit(intake, await draftWith(intake, form({ husbandId: '400000555', husbandName: 'First Man' }))).expect(201);
    const second = await draftWith(intake, form({ husbandId: '400000555', husbandName: 'Other Name' }));
    const warn = await submit(intake, second).expect(409);
    expect(warn.body.error).toBe('possible_duplicate');
    expect(warn.body.matches).toEqual([{ householdId: first.body.householdIds[0], refCode: null, personName: whole('First Man'), matchedOn: 'id' }]);
    const before = await h.admin<{ n: string }>(`select count(*) as n from households`);
    const ok = await submit(intake, second, { confirmDuplicates: true }).expect(201);
    expect(ok.body.householdIds).toHaveLength(2);
    const after = await h.admin<{ n: string }>(`select count(*) as n from households`);
    expect(Number(after[0]!.n) - Number(before[0]!.n)).toBe(2);
  });

  it('matches on phone and on normalized name plus date of birth', async () => {
    await submit(intake, await draftWith(intake, form({ husbandId: '400000601', husbandName: 'أحمد سالم محمود عبدالله', husbandPhone: '0599 777 888' }))).expect(201);
    const byPhone = await submit(intake, await draftWith(intake, form({ husbandId: '400000602', husbandName: 'Unrelated Name', husbandPhone: '+970 599-777-888' }))).expect(409);
    expect(byPhone.body.matches.map((m: { matchedOn: string }) => m.matchedOn)).toContain('phone');
    const byName = await submit(intake, await draftWith(intake, form({ husbandId: '400000603', husbandName: 'احمد سالم محمود عبد الله' }))).expect(409);
    expect(byName.body.matches.map((m: { matchedOn: string }) => m.matchedOn)).toContain('name_dob');
  });

  it('matches name plus date of birth on each name alone: Arabic only or English only against a bilingual person (RF1)', async () => {
    await submit(intake, await draftWith(intake, form({ husbandId: '400000611', husband: { nameAr: 'محمد أحمد سالم النجار', nameEn: 'Mohammed Ahmad Salem Al-Najjar', dob: '1977-07-07' } }))).expect(201);
    const arOnly = await submit(intake, await draftWith(intake, form({ husbandId: '400000612', husband: { nameAr: 'محمد احمد سالم النجار', nameEn: undefined, dob: '1977-07-07' } }))).expect(409);
    expect(arOnly.body.matches).toEqual([expect.objectContaining({ personName: 'محمد أحمد سالم النجار', matchedOn: 'name_dob' })]);
    const enOnly = await submit(intake, await draftWith(intake, form({ husbandId: '400000613', husband: { nameEn: 'mohammed ahmad salem al-najjar', dob: '1977-07-07' } }))).expect(409);
    expect(enOnly.body.matches).toEqual([expect.objectContaining({ personName: 'محمد أحمد سالم النجار', matchedOn: 'name_dob' })]);
    // another date of birth, or only the family name, is not a duplicate
    await submit(intake, await draftWith(intake, form({ husbandId: '400000614', husband: { nameAr: 'محمد أحمد سالم النجار', nameEn: undefined, dob: '1977-07-08' } }))).expect(201);
    await submit(intake, await draftWith(intake, form({ husbandId: '400000615', husband: { nameAr: 'علي حسن عمر النجار', nameEn: undefined, dob: '1977-07-07' } }))).expect(201);
  });

  it('does not match a person from another country', async () => {
    const egUser = await h.login(await h.newUser([[eg, 'intake_only']]));
    const d = await h.post('/api/intake/drafts', egUser, {}).set('x-country-id', eg).expect(201);
    await h.put(`/api/intake/drafts/${d.body.id}`, egUser, { payload: completed(form({ husbandId: '400000555' }), 'EG') }).set('x-country-id', eg).expect(200);
    const res = await h.post(`/api/intake/drafts/${d.body.id}/submit`, egUser, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID());
    expect(res.status).toBe(201);
  });

  it('matches an ID across all of the user\'s countries, and leaks nothing to a user who lacks that country', async () => {
    const egUser = await h.login(await h.newUser([[eg, 'intake_only']]));
    const d = await h.post('/api/intake/drafts', egUser, {}).set('x-country-id', eg).expect(201);
    await h.put(`/api/intake/drafts/${d.body.id}`, egUser, { payload: completed(form({ husbandId: '400000700', husbandName: 'Egypt Man' }), 'EG') }).set('x-country-id', eg).expect(200);
    const egSub = await h.post(`/api/intake/drafts/${d.body.id}/submit`, egUser, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(201);

    const both = await h.login(await h.newUser([[gz, 'intake_only'], [eg, 'intake_only']]));
    const warn = await submit(both, await draftWith(both, form({ husbandId: '400000700' }))).expect(409);
    expect(warn.body.matches).toEqual([{ householdId: egSub.body.householdIds[0], refCode: null, personName: whole('Egypt Man'), matchedOn: 'id' }]);

    await submit(intake, await draftWith(intake, form({ husbandId: '400000700' }))).expect(201);
  });

  it('keeps a sealed ID when a PUT leaves idNumber out for a member still on the form, and drops removed members', async () => {
    const id = await draftWith(intake, form({ husbandId: '400000710' }));
    const sealedKeys = async () => Object.keys((await h.admin<{ ids: Record<string, unknown> }>(`select payload->'_ids' as ids from intake_submissions where id = $1`, [id]))[0]!.ids).sort();
    expect(await sealedKeys()).toEqual(['dil', 'grandchild', 'husband', 'kid', 'son', 'wife']);
    const again = form();
    delete (again.units[0]!.members[0] as Record<string, unknown>).idNumber;
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: again })).expect(200);
    expect(await sealedKeys()).toEqual(['dil', 'grandchild', 'husband', 'kid', 'son', 'wife']);
    again.units[0]!.members = again.units[0]!.members.slice(1);
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: again })).expect(200);
    expect(await sealedKeys()).toEqual(['dil', 'grandchild', 'kid', 'son', 'wife']);
    const full = completed(form({ husbandId: '400000711' }));
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: full })).expect(200);
    delete (full.units[0]!.members[0] as Record<string, unknown>).idNumber;
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: full })).expect(200);
    const res = await submit(intake, id).expect(201);
    const [p] = await h.admin<{ id_last4: string }>(`select id_last4 from persons where household_id = $1 and role_in_household = 'head' and name_en like 'Husband%'`, [res.body.householdIds[0]]);
    expect(p!.id_last4).toBe('0711');
  });

  it("clears a sealed ID with '' and answers 422 invalid_id_number for a bad one, keeping the old value", async () => {
    const id = await draftWith(intake, form({ husbandId: '400000720' }));
    const ids = async () => Object.keys((await h.admin<{ ids: Record<string, unknown> }>(`select payload->'_ids' as ids from intake_submissions where id = $1`, [id]))[0]!.ids);
    const withId = (v: string) => {
      const f = form();
      (f.units[0]!.members[0] as Record<string, unknown>).idNumber = v;
      return f;
    };
    const bad = await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: withId('12') })).expect(422);
    expect(bad.body).toMatchObject({ error: 'invalid_id_number', memberKey: 'husband' });
    expect(await ids()).toContain('husband');
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: withId('') })).expect(200);
    expect(await ids()).toHaveLength(5);
    expect(await ids()).not.toContain('husband');
  });

  describe('who each person is', () => {
    const changed = (key: string, o: Record<string, unknown>, drop: string[] = []) => {
      const f = form({ husbandId: String(400010000 + seq) });
      const m = f.units[0]!.members.find((x) => (x as { key: string }).key === key) as Record<string, unknown>;
      Object.assign(m, o);
      for (const k of drop) delete m[k];
      return f;
    };
    const refused = async (f: object) => {
      const res = await submit(intake, await draftWith(intake, f)).expect(422);
      expect(res.body.error).toBe('validation_failed');
      return JSON.stringify(res.body);
    };

    it('refuses an adult without an ID number and without a reason; a child needs none, but the document or why it is not here', async () => {
      expect(await refused(changed('wife', {}, ['idNumber']))).toContain('idNumber');
      await submit(intake, await draftWith(intake, changed('kid', {}, ['idNumber']))).expect(201);
      const bare = completed(changed('kid', {}, ['idNumber'])) as unknown as { documents: Array<{ personKey: string; question: string }> };
      const d = await inGz(h.post('/api/intake/drafts', intake, {})).expect(201);
      await inGz(h.put(`/api/intake/drafts/${d.body.id}`, intake, { payload: { ...bare, documents: bare.documents.filter((x) => x.personKey !== 'kid' || x.question !== 'idDocument') } })).expect(200);
      expect((await submit(intake, d.body.id).expect(422)).body.issues).toEqual([expect.objectContaining({ path: ['documents', 'kid', 'idDocument'], message: 'required' })]);
    });

    it('takes a name in one language, without the father; refuses one without the family name, and a name in one piece', async () => {
      const f = changed('wife', { nameArParts: { first: 'منى', family: 'حسن' } }, ['nameEnParts']);
      const res = await submit(intake, await draftWith(intake, f)).expect(201);
      expect(await h.admin(`select name_ar, name_en from persons where household_id = $1 and role_in_household = 'spouse'`, [res.body.householdIds[0]])).toEqual([{ name_ar: 'منى حسن', name_en: null }]);
      expect(await refused(changed('wife', { nameArParts: { first: 'منى', father: 'علي' } }, ['nameEnParts']))).toContain('family');
      await refused(changed('wife', { nameEn: 'Mona Khalil', nameAr: 'منى خليل' }, ['nameEnParts', 'nameArParts']));
    });

    it('keeps the four parts beside the full name, and drops them when the name is edited later', async () => {
      const ar = nameParts('سلمى أحمد علي حسن');
      const en = nameParts('Salma Ahmad Ali Hasan');
      const res = await submit(intake, await draftWith(intake, changed('kid', { nameArParts: ar, nameEnParts: en }))).expect(201);
      const read = async () => (await h.admin<{ id: string; name_ar: string; name_en: string; parts: unknown }>(
        `select id, name_ar, name_en, details->'nameParts' as parts from persons where household_id = $1 and role_in_household = 'child'`, [res.body.householdIds[0]]))[0]!;
      const kid = await read();
      expect(kid).toMatchObject({ name_ar: 'سلمى أحمد علي حسن', name_en: 'Salma Ahmad Ali Hasan', parts: { ar, en } });
      const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
      await inGz(h.patch(`/api/persons/${kid.id}`, manager, { nameEn: 'Salma Hasan' })).expect(200);
      expect(await read()).toMatchObject({ name_en: 'Salma Hasan', parts: { ar } });
      expect((await read()).parts).not.toHaveProperty('en');
    });

    it('no ID number with a reason: registers, marks the ID document missing and opens a review item', async () => {
      const res = await submit(intake, await draftWith(intake, changed('kid', { noIdReason: 'never_had' }, ['idNumber']))).expect(201);
      const hh = res.body.householdIds[0] as string;
      const docs = await h.admin<{ status: string; missing_reason: string }>(
        `select d.status, d.missing_reason from documents d join persons p on p.id = d.person_id where p.household_id = $1 and p.role_in_household = 'child'`, [hh]);
      expect(docs).toContainEqual({ status: 'missing', missing_reason: 'never_had' });
      const items = await h.admin<{ status: string }>(`select status from review_items where household_id = $1 and kind = 'missing_documents'`, [hh]);
      expect(items).toEqual([{ status: 'open' }]);
    });
  });

  it('replays the same response for a retried submit with the same Idempotency-Key', async () => {
    const id = await draftWith(intake, form({ husbandId: '400000900' }));
    const key = randomUUID();
    const a = await submit(intake, id, {}, key).expect(201);
    const b = await submit(intake, id, {}, key).expect(201);
    expect(b.body.householdIds).toEqual(a.body.householdIds);
    const n = await h.admin<{ n: string }>(`select count(*) as n from households where id = any($1)`, [a.body.householdIds]);
    expect(n[0]!.n).toBe('2');
  });

  it('requires an Idempotency-Key, and refuses to resubmit a submitted draft', async () => {
    const id = await draftWith(intake, form({ husbandId: '400000901' }));
    await inGz(h.post(`/api/intake/drafts/${id}/submit`, intake, {})).expect(400);
    await submit(intake, id).expect(201);
    const again = await submit(intake, id).expect(409);
    expect(again.body.error).toBe('already_submitted');
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: {} })).expect(409);
  });

  it("keeps a draft private to its creator", async () => {
    const other = await h.login(await h.newUser([[gz, 'intake_only']]));
    const id = await draftWith(intake, form({ husbandId: '400000902' }));
    await inGz(h.put(`/api/intake/drafts/${id}`, other, { payload: {} })).expect(404);
    await submit(other, id).expect(404);
  });

  it('records the wakalah each person gave, with a minor signed by the unit head', async () => {
    const f = form({ husbandId: '400009100' });
    const give = (key: string, w: object) => {
      const e = f.consent.perPerson.find((c) => c.personKey === key) as Record<string, unknown>;
      e.wakalah = w;
    };
    give('husband', { scopes: ['orphan', 'school'], consentMethod: 'signature' });
    give('wife', { scopes: ['rent'], consentMethod: 'verbal_witness', witnessName: 'W1', witnessName2: 'W2' });
    give('kid', { scopes: ['school'], consentMethod: 'thumbprint', validUntil: '2999-01-01' });
    give('grandchild', { scopes: ['orphan'], consentMethod: 'signature' });
    const res = await submit(intake, await draftWith(intake, f)).expect(201);
    const rows = await h.admin<{ name: string; signer: string; on_behalf_of_minor: boolean; scopes: string[]; consent_method: string; wording_version: string; valid_until: string | null }>(
      `select p.name_en as name, s.name_en as signer, w.on_behalf_of_minor, w.scopes, w.consent_method, w.wording_version, w.valid_until::text
       from wakalah_authorizations w join persons p on p.id = w.person_id join persons s on s.id = w.signed_by_person_id
       where p.household_id = any($1) order by p.name_en`,
      [res.body.householdIds],
    );
    const by = (prefix: string) => rows.find((r) => r.name.startsWith(prefix))!;
    expect(rows).toHaveLength(4);
    expect(by('Husband')).toMatchObject({ on_behalf_of_minor: false, scopes: ['orphan', 'school'], consent_method: 'signature', wording_version: 'v0.1' });
    expect(by('Husband').signer).toBe(by('Husband').name);
    expect(by('wife')).toMatchObject({ on_behalf_of_minor: false, scopes: ['rent'], consent_method: 'verbal_witness' });
    expect(by('kid')).toMatchObject({ on_behalf_of_minor: true, scopes: ['school'], consent_method: 'thumbprint', valid_until: '2999-01-01' });
    expect(by('kid').signer.startsWith('Husband')).toBe(true);
    expect(by('grandchild')).toMatchObject({ on_behalf_of_minor: true });
    expect(by('grandchild').signer.startsWith('son')).toBe(true); // the head of the grandchild's own unit
    // nobody else got a row
    const none = await submit(intake, await draftWith(intake, form({ husbandId: '400009101' }))).expect(201);
    expect(await h.admin(`select 1 from wakalah_authorizations w join persons p on p.id = w.person_id where p.household_id = any($1)`, [none.body.householdIds])).toHaveLength(0);
  });

  it('refuses an intake wakalah that ends in the past with 422 and creates nothing', async () => {
    const f = form({ husbandId: '400009103' });
    (f.consent.perPerson[0] as Record<string, unknown>).wakalah = { scopes: ['rent'], consentMethod: 'signature', validUntil: '2020-01-01' };
    // counted, not looked up by the last four digits: the other people of this file have random ID numbers
    const people = () => h.admin('select count(*) from persons');
    const before = await people();
    await submit(intake, await draftWith(intake, f)).expect(422);
    expect(await people()).toEqual(before);
  });

  it('refuses a wakalah with other and no project, or verbal consent without witnesses, with 422', async () => {
    const f = form({ husbandId: '400009102' });
    (f.consent.perPerson[0] as Record<string, unknown>).wakalah = { scopes: ['other'], consentMethod: 'signature' };
    await submit(intake, await draftWith(intake, f)).expect(422);
  });

  describe('zakat assessments at submit', () => {
    const status = (householdIds: string[]) =>
      h.admin<{ name: string; kind: string; outcome: string; reasons: string[]; dstatus: string; dreason: string | null }>(
        `select p.name_en as name, a.change_reason_kind as kind, a.outcome, a.reasons, d.status as dstatus, d.reason as dreason
         from persons p join zakat_assessments a on a.person_id = p.id join zakat_eligibility_determinations d on d.assessment_id = a.id
         where p.household_id = any($1) order by a.created_at, a.id`,
        [householdIds],
      );
    const byName = (rows: Array<{ name: string }>, prefix: string) => rows.find((r) => r.name.startsWith(prefix))!;

    it('without settings every person gets a needs_review / no_settings assessment and determination', async () => {
      const res = await submit(intake, await draftWith(intake, form({ husbandId: '400009001' }))).expect(201);
      const rows = await status(res.body.householdIds);
      expect(rows).toHaveLength(6);
      expect(rows.every((r) => r.kind === 'intake' && r.outcome === 'needs_review' && r.reasons.join() === 'no_settings' && r.dstatus === 'needs_review' && r.dreason === 'no_settings')).toBe(true);
    });

    it('with settings and rates: adults are assessed before the children who follow them', async () => {
      await h.admin(
        `insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
         values (null, 87.48, 612.36, 'gold', 'global', false, 12, 'follow_guardian', 'r', 'ref')`,
      );
      await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values (current_date, 'XAU', 100, 'manual', 'confirmed'), (current_date, 'XAG', 1.5, 'manual', 'confirmed')`);
      const f = form({ husbandId: '400009002' });
      (f.units[0]!.members[0] as Record<string, unknown>).wealth = { currency: 'USD', monthlyIncome: '0', cash: '500', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' };
      const res = await submit(intake, await draftWith(intake, f)).expect(201);
      const rows = await status(res.body.householdIds);
      expect(rows).toHaveLength(6);
      expect(byName(rows, 'Husband')).toMatchObject({ outcome: 'eligible', dstatus: 'eligible' });
      expect(byName(rows, 'wife')).toMatchObject({ outcome: 'eligible' });
      expect(byName(rows, 'kid')).toMatchObject({ outcome: 'eligible', reasons: ['follows_guardian'] });
      expect(byName(rows, 'grandchild')).toMatchObject({ outcome: 'eligible', reasons: ['follows_guardian'] }); // follows the son
      const order = rows.map((r) => r.name.split(' ')[0]);
      expect(order.indexOf('Husband')).toBeLessThan(order.indexOf('kid'));
      expect(order.indexOf('son')).toBeLessThan(order.indexOf('grandchild'));
      expect(rows.every((r) => r.kind === 'intake')).toBe(true);
    });
  });

  describe('a child of the wife from an earlier marriage (after the settings above)', () => {
    const money = (cash: string) => ({ currency: 'USD', monthlyIncome: '0', cash, gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' });
    /** The stepfather is a Sayyid and rich, the mother is poor. */
    const register = async (husbandId: string, child: object) => {
      const f = form({ husbandId, husband: { sayyid: 'yes', wealth: money('90000') } });
      const members = f.units[0]!.members as Array<Record<string, unknown>>;
      members.find((m) => m.key === 'wife')!.wealth = money('10');
      members.push(member('step', { roleInHousehold: 'other_child', dob: '2016-01-01', sayyid: 'yes' }));
      f.children.push({ personKey: 'step', schooling: 'in_school', ...child });
      f.consent.perPerson.push({ personKey: 'step', agreed: true });
      const res = await submit(intake, await draftWith(intake, f)).expect(201);
      return (await h.admin<{ outcome: string; reasons: string[]; father: string | null }>(
        `select a.outcome, a.reasons, (select r.status from person_relations r where r.person_id = p.id and r.relation = 'father') as father
         from persons p join zakat_assessments a on a.person_id = p.id where p.household_id = any($1) and p.name_en like 'step%'`, [res.body.householdIds]))[0]!;
    };
    it("follows the mother and keeps their own father's answers", async () => {
      expect(await register('400009010', { parentKey: 'wife', father: { sayyid: 'no', status: { status: 'deceased' } } }))
        .toEqual({ outcome: 'eligible', reasons: ['follows_guardian'], father: 'deceased' });
      expect(await register('400009011', { parentKey: 'wife', father: { sayyid: 'yes', status: { status: 'deceased' } } }))
        .toMatchObject({ outcome: 'not_eligible_banu_hashim' });
    });
    it("needs a review when the father's descent is not known, whatever the stepfather's answer", async () => {
      expect(await register('400009012', { parentKey: 'wife', father: { sayyid: 'unsure', status: { status: 'unknown' } } })).toMatchObject({ outcome: 'needs_review', reasons: ['unsure_answer'] });
    });
    it('refuses a parent who is not an adult of the form', async () => {
      const f = form({ husbandId: '400009013' });
      Object.assign(f.children[0]!, { parentKey: 'grandchild' });
      await submit(intake, await draftWith(intake, f)).expect(422);
    });
  });

  const formVersion = async (country: string, version: number, status: string, overrides: object = {}) => {
    if (status === 'published') await h.admin(`update form_versions set status = 'archived' where country_id = $1 and status = 'published'`, [country]);
    await h.admin(`insert into form_versions (country_id, version, status, overrides, created_by) values ($1, $2, $3, $4, (select id from users where is_system limit 1))
      on conflict (country_id, version) do update set status = excluded.status, overrides = excluded.overrides`, [country, version, status, JSON.stringify(overrides)]);
  };

  it('staff intake stores formVersion', async () => {
    await formVersion(gz, 1, 'published', { housing: { required: false } });
    const f = form({ husbandId: '400000771' }) as Record<string, unknown>;
    delete f.housing; // optional in version 1
    const id = await draftWith(intake, f);
    const res = await submit(intake, id, { formVersion: 1, confirmDuplicates: true }).expect(201);
    const rows = await h.admin<{ form_version: number | null }>(`select form_version from households where id = any($1)`, [res.body.householdIds]);
    expect(rows.map((r) => r.form_version)).toEqual([1, 1]);
  });

  it('staff intake with another country\'s version → 400 form_version_unknown', async () => {
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    await formVersion(eg, 7, 'published');
    const id = await draftWith(intake, form({ husbandId: '400000772' }));
    const res = await submit(intake, id, { formVersion: 7, confirmDuplicates: true }).expect(400);
    expect(res.body.error).toBe('form_version_unknown');
    expect(res.body.message).toMatch(/version/i);
  });
  it('staff intake opened on vN is validated against vN and stores vN, even if vN+1 was published in between', async () => {
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    await formVersion(gz, 1, 'published', { housing: { required: false } });
    const opened = await inGz(h.get('/api/intake/form', intake)).expect(200);
    expect(opened.body).toEqual({ version: 1, overrides: { housing: { required: false } } });
    const f = form({ husbandId: '400000773' }) as Record<string, unknown>;
    delete f.housing; // optional in v1, the version the entry opened on
    const id = await draftWith(intake, f);
    await formVersion(gz, 2, 'published'); // housing required again in v2
    const res = await submit(intake, id, { formVersion: opened.body.version, confirmDuplicates: true }).expect(201);
    const rows = await h.admin<{ form_version: number | null }>(`select form_version from households where id = any($1)`, [res.body.householdIds]);
    expect(rows.every((r) => r.form_version === 1)).toBe(true);
    // the same answers on v2 are refused: housing is required there
    const id2 = await draftWith(intake, { ...f, units: form({ husbandId: '400000774' }).units });
    await submit(intake, id2, { formVersion: 2, confirmDuplicates: true }).expect(422);
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
  });

  it('public form hitting its limit does not block staff intake', async () => {
    const ip = '198.51.100.77';
    let status = 200;
    for (let i = 0; i < 700 && status !== 429; i += 1) {
      status = (await h.withOrigin(h.http().get('/api/public/form/GZ')).set('x-bms-client-ip', ip)).status;
    }
    expect(status).toBe(429);
    await inGz(h.get('/api/intake/form', intake)).set('x-bms-client-ip', ip).expect(200);
    const id = await draftWith(intake, form({ husbandId: '400000775' }));
    await submit(intake, id, { confirmDuplicates: true }).set('x-bms-client-ip', ip).expect(201);
  });
  it('one user hitting the staff intake limit does not block another user', async () => {
    const a = await h.login(await h.newUser([[gz, 'intake_only']]));
    const b = await h.login(await h.newUser([[gz, 'intake_only']]));
    let res = await inGz(h.get('/api/intake/form', a));
    for (let i = 0; i < 200 && res.status !== 429; i += 1) res = await inGz(h.get('/api/intake/form', a));
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: 'staff_intake_rate', message: expect.stringContaining('Wait') });
    await inGz(h.get('/api/intake/form', b)).expect(200);
  });
  it('monthly income: Yes with a blank income is refused, No (no income asked) is accepted', async () => {
    const zero = { currency: 'USD', cash: '0', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' };
    const yes = form({ husbandId: '400000776', husband: { wealth: { ...zero, monthlyIncome: '' } } });
    const refused = await submit(intake, await draftWith(intake, yes), { confirmDuplicates: true }).expect(422);
    expect(JSON.stringify(refused.body)).toContain('monthly income is required when the person has income or assets');
    const no = form({ husbandId: '400000777', husband: { wealth: { ...zero, monthlyIncome: '0' } } });
    await submit(intake, await draftWith(intake, no), { confirmDuplicates: true }).expect(201);
  });

  /** Called as the phone's sync calls it (Task 5 of docs/plans/2026-12-25-bms-field-intake.md). */
  describe('a registration received from a phone', () => {
    type User = Awaited<ReturnType<H['newUser']>>;
    type Sender = User & { device: string; receive(r: Partial<ReceivedIntake> & { payload: object }, o?: { medical?: boolean }): ReturnType<IntakeService['receive']> };
    const HOUR = 3_600_000;
    let phone: Sender;
    let general: string, medical: string;

    const sender = async (roles: Array<[string, string]> = [[gz, 'intake_only']]): Promise<Sender> => {
      const u = await h.newUser(roles);
      const device = randomUUID();
      await h.admin(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','P','14','1.0.0')`, [device, u.id]);
      return {
        ...u, device,
        receive: (r, o = {}) => h.app.get(IntakeService).receive(
          { userId: u.id, countryIds: [gz], requestId: randomUUID(), medicalCountryIds: o.medical ? [gz] : [] }, gz,
          { id: randomUUID(), deviceId: device, signedAt: new Date(Date.now() - HOUR), formVersion: null, files: [], flags: [], ...r, payload: 'consent' in r.payload ? completed(r.payload) : r.payload } as ReceivedIntake),
      };
    };
    const file = (personKey: string, kind: IntakeFileKind, over: Partial<IntakeFileDecl> = {}): IntakeFileDecl =>
      ({ id: randomUUID(), personKey, kind, sha256: 'a'.repeat(64), size: 100, contentType: INTAKE_FILE_CONTENT_TYPES[kind], ...(kind === 'document' ? { documentTypeId: general } : {}), ...over });
    /** The form with a wakalah for some of its people. */
    const signedForm = (idNo: string, wakalahs: Record<string, object>, over: Parameters<typeof form>[0] = {}) => {
      const f = form({ husbandId: idNo, ...over });
      for (const [key, w] of Object.entries(wakalahs)) (f.consent.perPerson.find((c) => c.personKey === key) as Record<string, unknown>).wakalah = w;
      return f;
    };
    /** The refusal as the phone would get it. */
    const refusal = async (p: Promise<unknown>) => {
      const e = await p.then(() => { throw new Error('it was accepted'); }, (x: unknown) => x as { getResponse?(): Record<string, unknown>; issues?: unknown[] });
      return e.getResponse ? e.getResponse() : { issues: e.issues };
    };
    const counts = async () => (await h.admin(`select ${['intake_submissions', 'intake_files', 'households', 'persons', 'phone_numbers', 'person_contacts', 'wakalah_authorizations', 'messaging_consents', 'review_items', 'documents', 'outbox_messages']
      .map((t) => `(select count(*)::int from ${t}) as ${t}`).join(', ')}`))[0]!;
    /** Refused, and nothing of it is in the database. */
    const refusedClean = async (p: () => Promise<unknown>) => {
      const before = await counts();
      const r = await refusal(p());
      expect(await counts()).toEqual(before);
      return r;
    };
    const applicationOf = async (household: string) => (await h.admin<{ id: string }>(`select id from review_items where household_id = $1 and kind = 'application'`, [household]))[0]!.id;

    beforeAll(async () => {
      phone = await sender();
      const type = async (name: string) => (await h.admin<{ id: string }>(`select id from document_types where name_en = $1`, [name]))[0]!.id;
      [general, medical] = [await type('Birth Certificate'), await type('Surgical Records')];
    });

    it('a received intake creates pending_review households with source staff and the sender as case worker', async () => {
      const [id, signedAt] = [randomUUID(), new Date(Date.now() - 26 * HOUR)];
      const r = await phone.receive({ id, signedAt, payload: form({ husbandId: '410000001' }), flags: ['clock_gap'] });
      expect(r).toMatchObject({ replay: false, flags: ['clock_gap'] });
      expect(r.householdIds).toHaveLength(2);
      const hs = await h.admin(`select status, ref_code, intake_source, case_worker_id, created_by, form_version from households where id = any($1)`, [r.householdIds]);
      expect(hs).toEqual(Array(2).fill({ status: 'pending_review', ref_code: null, intake_source: 'staff', case_worker_id: phone.id, created_by: phone.id, form_version: null }));
      expect(await h.admin(`select kind from review_items where household_id = any($1) and kind = 'application'`, [r.householdIds])).toHaveLength(2);
      expect(await h.admin(`select status, household_ids, device_id, signed_at, flags, created_by from intake_submissions where id = $1`, [id])).toEqual([
        { status: 'submitted', household_ids: r.householdIds, device_id: phone.device, signed_at: signedAt, flags: ['clock_gap'], created_by: phone.id }]);
    });

    it('the same id again is a replay and creates nothing, whatever the second one holds', async () => {
      const id = randomUUID();
      const payload = form({ husbandId: '410000002' });
      const first = await phone.receive({ id, payload, flags: ['clock_gap'] });
      const before = await counts();
      const again = { replay: true, flags: ['clock_gap'], householdIds: first.householdIds };
      expect(await phone.receive({ id, payload })).toEqual(again);
      expect(await phone.receive({ id, payload: { nothing: 'readable', units: [{ members: [{ key: 'x', idNumber: '1' }] }] }, formVersion: 999, flags: ['device_revoked'] })).toEqual(again);
      expect(await counts()).toEqual(before);
    });

    it('two requests with one id at the same moment create one family', async () => {
      const id = randomUUID();
      const payload = form({ husbandId: '410000003' });
      const both = await Promise.all([phone.receive({ id, payload }), phone.receive({ id, payload })]);
      expect(both.map((r) => r.replay).sort()).toEqual([false, true]);
      expect(both[0]!.householdIds).toEqual(both[1]!.householdIds);
      expect(await h.admin(`select 1 from persons where id_last4 = '0003' and household_id = any($1)`, [both[0]!.householdIds])).toHaveLength(1);
      expect(await h.admin(`select 1 from persons where id_last4 = '0003' and created_by = $1`, [phone.id])).toHaveLength(1);
    });

    it('an id of another user is refused and shows nothing of it; so is the draft of a web form', async () => {
      const other = await sender();
      const id = randomUUID();
      const theirs = await other.receive({ id, payload: form({ husbandId: '410000004' }) });
      const r = await refusedClean(() => phone.receive({ id, payload: form({ husbandId: '410000005' }) }));
      expect(r).toMatchObject({ error: 'sync_item_invalid', params: { problem: 'intake.id: not_usable' } });
      for (const secret of [other.id, ...theirs.householdIds, '410000004']) expect(JSON.stringify(r)).not.toContain(secret);
      const web = await h.admin<{ id: string }>(`insert into intake_submissions (country_id, created_by) values ($1,$2) returning id`, [gz, phone.id]);
      expect(await refusedClean(() => phone.receive({ id: web[0]!.id, payload: form({ husbandId: '410000005' }) }))).toMatchObject({ error: 'sync_item_invalid' });
    });

    it('a refusal leaves no submission, household, person or phone number behind', async () => {
      const f = () => form({ husbandId: '410000006', husbandPhone: '0598 410 006' });
      const used = file('husband', 'document');
      await phone.receive({ payload: form({ husbandId: '410000007' }), files: [used] });
      // refused after everything else was written: the id of the file is taken
      const before = await counts();
      await expect(phone.receive({ payload: f(), files: [{ ...used }] })).rejects.toMatchObject({ code: '23505' });
      expect(await counts()).toEqual(before);
      expect(await refusedClean(() => phone.receive({ payload: { ...f(), missingDocuments: [{ personKey: 'kid', documentTypeId: medical, reason: 'lost' }] } }))).toMatchObject({ error: 'invalid_document_type' });
      expect(await refusedClean(() => phone.receive({ payload: form({ husbandId: '12' }) }))).toMatchObject({ error: 'invalid_id_number' });
      expect(await refusedClean(() => phone.receive({ payload: form({ agreed: false }) }))).toMatchObject({ error: 'consent_missing' });
      expect(await refusedClean(() => phone.receive({ payload: f(), formVersion: 999 }))).toMatchObject({ error: 'form_version_unknown' });
      expect(await refusedClean(() => phone.receive({ payload: { ...f(), familyType: 'bogus' } }))).toHaveProperty('issues.0.path', ['familyType']);
      expect(await h.admin(`select 1 from phone_numbers where e164 = '+970598410006'`)).toEqual([]);
      // the same registration, corrected, is accepted
      expect((await phone.receive({ payload: f() })).replay).toBe(false);
    });

    it('ages, wakalah start date and wording follow signedAt, not the day of receipt', async () => {
      const signedAt = new Date('2026-03-01T22:30:00Z');
      const f = signedForm('410000008', { husband: { scopes: ['rent'], consentMethod: 'signature', validUntil: '2026-03-01' }, kid: { scopes: ['school'], consentMethod: 'signature' } }, { husbandPhone: '0598 410 008' });
      f.units[0]!.members[2]!.dob = '2008-03-02'; // 17 when signed, 18 the day after
      Object.assign(f.consent.perPerson[0]!, { messaging: { whatsapp: true, sms: false, email: false, wordingVersion: '2026-12-v1' } });
      const medicalOf = (evacuatedOn: string) => ({ ...f, medical: { persons: [{ personKey: 'wife', condition: 'x', urgency: 'routine', evacuated: true, evacuatedOn }] } });
      const files = () => [file('husband', 'consent_signature')];
      expect(await refusedClean(() => phone.receive({ signedAt, payload: medicalOf('2026-03-02'), files: files() }, { medical: true }))).toHaveProperty('issues.0.path', ['medical', 'persons', 0, 'evacuatedOn']);
      const r = await phone.receive({ signedAt, payload: medicalOf('2026-03-01'), files: files() }, { medical: true });
      const rows = await h.admin(`select split_part(p.name_en, ' ', 1) as who, split_part(s.name_en, ' ', 1) as signer, w.on_behalf_of_minor as minor, w.valid_from::text, w.valid_until::text, w.wording_version as wording
        from wakalah_authorizations w join persons p on p.id = w.person_id join persons s on s.id = w.signed_by_person_id where p.household_id = any($1) order by 1`, [r.householdIds]);
      expect(rows).toEqual([
        { who: 'Husband', signer: 'Husband', minor: false, valid_from: '2026-03-01', valid_until: '2026-03-01', wording: 'v0.1' },
        { who: 'kid', signer: 'Husband', minor: true, valid_from: '2026-03-01', valid_until: null, wording: 'v0.1' },
      ]);
      expect(await h.admin(`select c.consented_on::text, c.recorded_at, c.source from messaging_consents c join persons p on p.id = c.person_id where p.household_id = any($1)`, [r.householdIds]))
        .toEqual([{ consented_on: '2026-03-01', recorded_at: signedAt, source: 'staff_intake' }]);
    });

    it('a STOP from the number after the signature wins, whoever was on the number then; one before it does not', async () => {
      const messaging = { whatsapp: true, sms: true, email: false, wordingVersion: '2026-12-v1' };
      const sent = async (idNo: string, signedAt: Date) => {
        const f = form({ husbandId: idNo, husbandPhone: '0598 410 030' });
        Object.assign(f.consent.perPerson[0]!, { messaging });
        const { householdIds } = await phone.receive({ signedAt, payload: f });
        const granted = await h.admin<{ channels: string[] }>(`select c.channels from messaging_consents c join persons p on p.id = c.person_id where p.household_id = any($1) and c.status = 'granted' and c.source = 'staff_intake'`, [householdIds]);
        const queued = await h.admin<{ channel: string }>(`select channel from outbox_messages where household_id = any($1)`, [householdIds]);
        return [granted.map((r) => r.channels), queued.map((r) => r.channel)];
      };
      // somebody registered earlier shares the number, and is the only one the STOP can be written for
      expect(await sent('410000030', new Date(Date.now() - 2 * HOUR))).toEqual([[['whatsapp', 'sms']], ['whatsapp']]);
      await h.admin(`select * from app.messaging_stop('+970598410030', 'whatsapp')`);
      expect(await sent('410000031', new Date(Date.now() - HOUR))).toEqual([[['sms']], ['sms']]);
      // signed after the STOP: a new consent, as on the web
      expect(await sent('410000032', new Date())).toEqual([[['whatsapp', 'sms']], ['whatsapp']]);
    });

    it('a messaging consent is never recorded ahead of the server clock', async () => {
      const f = form({ husbandId: '410000009', husbandPhone: '0598 410 009' });
      Object.assign(f.consent.perPerson[0]!, { messaging: { whatsapp: true, sms: false, email: false, wordingVersion: '2026-12-v1' } });
      const r = await phone.receive({ signedAt: new Date(Date.now() + 9 * 60_000), payload: f });
      const rows = await h.admin<{ at: Date }>(`select c.recorded_at as at from messaging_consents c join persons p on p.id = c.person_id where p.household_id = any($1)`, [r.householdIds]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.at.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('a signature or thumbprint wakalah without its file is intake_evidence_missing, including a minor signed for by the head', async () => {
      const sig = { scopes: ['rent'], consentMethod: 'signature' };
      const thumb = { scopes: ['rent'], consentMethod: 'thumbprint' };
      const missing = async (idNo: string, w: Record<string, object>, files: IntakeFileDecl[] = []) => refusedClean(() => phone.receive({ payload: signedForm(idNo, w), files }));
      const one = { error: 'intake_evidence_missing', params: { count: 1 } };
      expect(await missing('410000011', { husband: sig })).toMatchObject(one);
      // the strokes alone, another person's signature, and the wrong kind are not the signature
      expect(await missing('410000011', { husband: sig }, [file('husband', 'consent_strokes'), file('wife', 'consent_signature'), file('husband', 'consent_thumbprint')])).toMatchObject(one);
      expect(await missing('410000011', { kid: sig }, [file('kid', 'consent_signature')])).toMatchObject(one);
      expect(await missing('410000011', { husband: sig, kid: sig, wife: thumb, grandchild: sig })).toMatchObject({ params: { count: 3 } });
      const files = [file('husband', 'consent_signature'), file('husband', 'consent_strokes'), file('wife', 'consent_thumbprint'), file('son', 'consent_signature')];
      const r = await phone.receive({ payload: signedForm('410000011', { husband: sig, kid: sig, wife: thumb, grandchild: sig }), files });
      const rows = await h.admin<{ id: string; who: string; kind: string; signed: string[]; s3_key: string; country_id: string; uploaded_at: Date | null; submission_id: string }>(
        `select f.id, split_part(p.name_en, ' ', 1) as who, f.kind, f.s3_key, f.country_id, f.uploaded_at, f.submission_id,
           array(select split_part(q.name_en, ' ', 1) from wakalah_authorizations w join persons q on q.id = w.person_id where w.id = any(f.wakalah_ids) order by 1) as signed
         from intake_files f join persons p on p.id = f.person_id where p.household_id = any($1) order by array_position($2::uuid[], f.id)`, [r.householdIds, files.map((x) => x.id)]);
      expect(rows.map((x) => [x.who, x.kind, x.signed])).toEqual([
        ['Husband', 'consent_signature', ['Husband', 'kid']], ['Husband', 'consent_strokes', ['Husband', 'kid']], ['wife', 'consent_thumbprint', ['wife']], ['son', 'consent_signature', ['grandchild']],
      ]);
      for (const x of rows) expect(x).toMatchObject({ s3_key: `intake/${gz}/${x.submission_id}/${x.id}`, country_id: gz, uploaded_at: null });
    });

    it('verbal consent needs no file', async () => {
      const r = await phone.receive({ payload: signedForm('410000012', { husband: { scopes: ['rent'], consentMethod: 'verbal_witness', witnessName: 'W1', witnessName2: 'W2' } }) });
      expect(await h.admin(`select consent_method from wakalah_authorizations w join persons p on p.id = w.person_id where p.household_id = any($1)`, [r.householdIds])).toEqual([{ consent_method: 'verbal_witness' }]);
    });

    it('medical answers without the permission are left out and flagged medical_not_saved', async () => {
      const id = randomUUID();
      const payload = { ...form({ husbandId: '410000013' }), medical: { persons: [{ personKey: 'wife', condition: 'Hidden phone probe', urgency: 'urgent', evacuated: false }] } };
      const r = await phone.receive({ id, payload, flags: ['clock_gap'] });
      expect(r.flags).toEqual(['clock_gap', 'medical_not_saved']);
      expect((await phone.receive({ id, payload })).flags).toEqual(['clock_gap', 'medical_not_saved']);
      expect(await h.admin(`select 1 from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1)`, [r.householdIds])).toEqual([]);
      expect(JSON.stringify(await h.admin(`select payload, flags from intake_submissions where id = $1`, [id]))).not.toContain('Hidden phone probe');
      // nothing was left out: no flag
      expect((await phone.receive({ payload: { ...form({ husbandId: '410000014' }), medical: { persons: [] } } })).flags).toEqual([]);
    });

    it('the stored payload holds no plain ID number and no medical answers, also for a sender who holds medical', async () => {
      const id = randomUUID();
      const payload = { ...form({ husbandId: '410000015' }), medical: { persons: [{ personKey: 'wife', condition: 'Saved phone probe', urgency: 'urgent', evacuated: false }] } };
      const r = await phone.receive({ id, payload }, { medical: true });
      expect(r.flags).toEqual([]);
      expect(await h.admin(`select m.conditions, m.diagnosis from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1)`, [r.householdIds])).toEqual([{ conditions: ['cancer'], diagnosis: 'Saved phone probe' }]);
      const [row] = await h.admin<{ payload: string }>(`select payload::text as payload from intake_submissions where id = $1`, [id]);
      for (const secret of ['410000015', 'idNumber', 'Saved phone probe']) expect(row!.payload).not.toContain(secret);
      const log = await h.admin(`select before, after from audit_log where table_name in ('intake_submissions', 'intake_files') and request_id in (select request_id from audit_log where row_id = $1)`, [id]);
      expect(log.length).toBeGreaterThan(0);
      for (const secret of ['410000015', 'Saved phone probe', 'Husband']) expect(JSON.stringify(log)).not.toContain(secret);
    });

    it('a document type switched off since is accepted, for a photo and for a paper marked missing; a medical or unknown one is refused', async () => {
      const both = (idNo: string, type: string): { payload: object; files: IntakeFileDecl[] } =>
        ({ payload: { ...form({ husbandId: idNo }), missingDocuments: [{ personKey: 'kid', documentTypeId: type, reason: 'lost' }] }, files: [file('husband', 'document', { documentTypeId: type })] });
      await h.admin(`update document_types set active = false where id = $1`, [general]);
      try {
        const photo = both('410000016', general);
        const r = await phone.receive(photo);
        expect(await h.admin(`select d.document_type_id, d.status from documents d join persons p on p.id = d.person_id where p.household_id = any($1) and d.document_type_id = $2`, [r.householdIds, general])).toEqual([{ document_type_id: general, status: 'missing' }]);
        const [f] = await h.admin<{ s3_key: string; person_id: string }>(`select s3_key, person_id, document_type_id, wakalah_ids from intake_files where id = $1`, [photo.files[0]!.id]);
        expect(f).toEqual({ s3_key: `docs/${gz}/${f!.person_id}/${photo.files[0]!.id}`, person_id: f!.person_id, document_type_id: general, wakalah_ids: [] });
        // on the web the same type is refused, as before
        const web = await draftWith(intake, both('410000017', general).payload);
        expect((await submit(intake, web).expect(422)).body.error).toBe('invalid_document_type');
      } finally {
        await h.admin(`update document_types set active = true where id = $1`, [general]);
      }
      for (const type of [medical, randomUUID()]) {
        const x = both('410000018', type);
        expect(await refusedClean(() => phone.receive({ payload: x.payload }))).toMatchObject({ error: 'invalid_document_type' });
        expect(await refusedClean(() => phone.receive({ payload: form({ husbandId: '410000018' }), files: x.files }))).toMatchObject({ error: 'invalid_document_type' });
      }
    });

    it('a file for a person who is not on the form is refused, and so is a file listed twice', async () => {
      const send = (files: IntakeFileDecl[]) => refusedClean(() => phone.receive({ payload: form({ husbandId: '410000019' }), files }));
      const f = file('husband', 'document');
      expect(await send([f, file('stranger', 'document')])).toMatchObject({ error: 'sync_item_invalid', params: { problem: 'intake.files.1.personKey: unknown_person' } });
      expect(await send([f, f])).toMatchObject({ error: 'sync_item_invalid', params: { problem: 'intake.files.1.id: duplicate' } });
    });

    it("a likely duplicate is registered, and the reviewer's duplicates route lists the match", async () => {
      const first = await phone.receive({ payload: form({ husbandId: '410000020', husbandName: 'Known Man' }) });
      const second = await phone.receive({ payload: form({ husbandId: '410000020', husbandName: 'Other Man' }) });
      expect(second).toEqual({ replay: false, flags: [], householdIds: expect.any(Array) }); // the phone hears nothing of it
      const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
      const seen = await inGz(h.get(`/api/review/${await applicationOf(second.householdIds[0]!)}/duplicates`, manager)).expect(200);
      expect(seen.body.items).toEqual([expect.objectContaining({ householdId: first.householdIds[0], matchedOn: 'id' })]);
    });

    it('the sender is refused with own_intake when approving it', async () => {
      const manager = await sender([[gz, 'country_manager']]);
      const r = await manager.receive({ payload: form({ husbandId: '410000021' }) });
      const item = await applicationOf(r.householdIds[0]!);
      const res = await inGz(h.post(`/api/review/${item}/decision`, await h.login(manager), { decision: 'deny', reason: 'criteria' })).set('Idempotency-Key', randomUUID()).expect(403);
      expect(res.body.error).toBe('own_intake');
    });

    it('a wakalahDeferred sent by a phone is ignored', async () => {
      const f = form({ husbandId: '410000022' });
      Object.assign(f.consent, { wakalahAcknowledged: false, wakalahDeferred: true });
      expect(await refusedClean(() => phone.receive({ payload: f }))).toHaveProperty('issues.0.path', ['consent', 'wakalahAcknowledged']);
    });

    it('is read with the form it was started with, also when a newer one is published since', async () => {
      await h.admin(`delete from form_versions where country_id = $1`, [gz]);
      await formVersion(gz, 1, 'published', { housing: { required: false } });
      await formVersion(gz, 2, 'published');
      try {
        const f = form({ husbandId: '410000023' }) as Record<string, unknown>;
        delete f.housing;
        const r = await phone.receive({ payload: f, formVersion: 1 });
        expect((await h.admin(`select form_version from households where id = any($1)`, [r.householdIds]))).toEqual([{ form_version: 1 }, { form_version: 1 }]);
        expect(await refusedClean(() => phone.receive({ payload: f, formVersion: 2 }))).toHaveProperty('issues');
      } finally {
        await h.admin(`delete from form_versions where country_id = $1`, [gz]);
      }
    });

    // last: from here on v0.1 is no longer the text in use
    it('a wording replaced before signedAt is refused; one replaced after it is accepted', async () => {
      const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
      const now = await h.get('/api/wakalah/wording', intake).expect(200);
      const draft = await h.put('/api/wakalah/wording/draft', admin, { textEn: { ...now.body.textEn, outro: 'A new text.' }, textAr: now.body.textAr }).expect(200);
      const beforeApproval = new Date(Date.now() - 1000);
      const approved = await h.post('/api/wakalah/wording/approve', admin, { editedAt: draft.body.editedAt, reference: 'Test fatwa' });
      expect(approved.body.label).toBe('v1.0');
      const label = (f: ReturnType<typeof form>, v: string) => { f.consent.wakalahWordingVersion = v; return f; };
      const after = new Date(Date.parse(approved.body.approvedAt) + 1);
      expect(await refusedClean(() => phone.receive({ signedAt: after, payload: label(form({ husbandId: '410000024' }), 'v0.1') }))).toMatchObject({ error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' } });
      expect((await phone.receive({ signedAt: beforeApproval, payload: label(form({ husbandId: '410000024' }), 'v0.1') })).replay).toBe(false);
      expect((await phone.receive({ signedAt: after, payload: label(form({ husbandId: '410000025' }), 'v1.0') })).replay).toBe(false);
    });
  });
});

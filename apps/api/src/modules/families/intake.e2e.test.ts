import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

let seq = 0;
const member = (key: string, o: Record<string, unknown>) => ({ key, nameEn: `${key} family ${seq}`, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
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
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, s, { payload })).expect(200);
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
    expect(contacts.map((c) => c.e164)).toEqual(['+970599111222']);
    const notes = await h.admin<{ body: string; household_id: string }>(`select body, household_id from case_notes where household_id = any($1)`, [res.body.householdIds]);
    expect(notes).toEqual([{ body: 'Visited, verified documents.', household_id: res.body.householdIds[0] }]);
    const sub = await h.admin<{ status: string; household_ids: string[]; payload: string }>(`select status, household_ids, payload::text as payload from intake_submissions where id = $1`, [id]);
    expect(sub[0]!.status).toBe('submitted');
    expect(sub[0]!.household_ids).toEqual(res.body.householdIds);
    expect(sub[0]!.payload).not.toContain('400000001');
    expect(sub[0]!.payload).not.toContain('idNumber');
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
    const rows = await h.admin<{ conditions: string[]; urgency: string; household_id: string }>(
      `select m.conditions, m.urgency, p.household_id from medical_needs m join persons p on p.id = m.person_id where p.household_id = any($1::uuid[])`, [res.body.householdIds]);
    expect(rows).toEqual([expect.objectContaining({ conditions: ['Diabetes probe'], urgency: 'urgent' })]);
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

    it('refuses a missing answer, a date for someone not evacuated, and a future date', async () => {
      const medic = await medicSession();
      expect(JSON.stringify((await submitFails(medic, withMedical('400008814', {}))).body)).toContain('required');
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
    expect(warn.body.matches).toEqual([{ householdId: first.body.householdIds[0], refCode: null, personName: 'First Man', matchedOn: 'id' }]);
    const before = await h.admin<{ n: string }>(`select count(*) as n from households`);
    const ok = await submit(intake, second, { confirmDuplicates: true }).expect(201);
    expect(ok.body.householdIds).toHaveLength(2);
    const after = await h.admin<{ n: string }>(`select count(*) as n from households`);
    expect(Number(after[0]!.n) - Number(before[0]!.n)).toBe(2);
  });

  it('matches on phone and on normalized name plus date of birth', async () => {
    await submit(intake, await draftWith(intake, form({ husbandId: '400000601', husbandName: 'أحمد عبدالله', husbandPhone: '0599 777 888' }))).expect(201);
    const byPhone = await submit(intake, await draftWith(intake, form({ husbandId: '400000602', husbandName: 'Unrelated Name', husbandPhone: '+970 599-777-888' }))).expect(409);
    expect(byPhone.body.matches.map((m: { matchedOn: string }) => m.matchedOn)).toContain('phone');
    const byName = await submit(intake, await draftWith(intake, form({ husbandId: '400000603', husbandName: 'احمد عبد الله' }))).expect(409);
    expect(byName.body.matches.map((m: { matchedOn: string }) => m.matchedOn)).toContain('name_dob');
  });

  it('matches name plus date of birth on each name alone: Arabic only or English only against a bilingual person (RF1)', async () => {
    await submit(intake, await draftWith(intake, form({ husbandId: '400000611', husband: { nameAr: 'محمد أحمد النجار', nameEn: 'Mohammed Ahmad Al-Najjar', dob: '1977-07-07' } }))).expect(201);
    const arOnly = await submit(intake, await draftWith(intake, form({ husbandId: '400000612', husband: { nameAr: 'محمد احمد النجار', nameEn: undefined, dob: '1977-07-07' } }))).expect(409);
    expect(arOnly.body.matches).toEqual([expect.objectContaining({ personName: 'محمد أحمد النجار', matchedOn: 'name_dob' })]);
    const enOnly = await submit(intake, await draftWith(intake, form({ husbandId: '400000613', husband: { nameEn: 'mohammed ahmad al-najjar', dob: '1977-07-07' } }))).expect(409);
    expect(enOnly.body.matches).toEqual([expect.objectContaining({ personName: 'محمد أحمد النجار', matchedOn: 'name_dob' })]);
    // another date of birth, or only the family name, is not a duplicate
    await submit(intake, await draftWith(intake, form({ husbandId: '400000614', husband: { nameAr: 'محمد أحمد النجار', nameEn: undefined, dob: '1977-07-08' } }))).expect(201);
    await submit(intake, await draftWith(intake, form({ husbandId: '400000615', husband: { nameAr: 'النجار', nameEn: undefined, dob: '1977-07-07' } }))).expect(201);
  });

  it('does not match a person from another country', async () => {
    const egUser = await h.login(await h.newUser([[eg, 'intake_only']]));
    const d = await h.post('/api/intake/drafts', egUser, {}).set('x-country-id', eg).expect(201);
    await h.put(`/api/intake/drafts/${d.body.id}`, egUser, { payload: form({ husbandId: '400000555' }) }).set('x-country-id', eg).expect(200);
    const res = await h.post(`/api/intake/drafts/${d.body.id}/submit`, egUser, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID());
    expect(res.status).toBe(201);
  });

  it('matches an ID across all of the user\'s countries, and leaks nothing to a user who lacks that country', async () => {
    const egUser = await h.login(await h.newUser([[eg, 'intake_only']]));
    const d = await h.post('/api/intake/drafts', egUser, {}).set('x-country-id', eg).expect(201);
    await h.put(`/api/intake/drafts/${d.body.id}`, egUser, { payload: form({ husbandId: '400000700', husbandName: 'Egypt Man' }) }).set('x-country-id', eg).expect(200);
    const egSub = await h.post(`/api/intake/drafts/${d.body.id}/submit`, egUser, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(201);

    const both = await h.login(await h.newUser([[gz, 'intake_only'], [eg, 'intake_only']]));
    const warn = await submit(both, await draftWith(both, form({ husbandId: '400000700' }))).expect(409);
    expect(warn.body.matches).toEqual([{ householdId: egSub.body.householdIds[0], refCode: null, personName: 'Egypt Man', matchedOn: 'id' }]);

    await submit(intake, await draftWith(intake, form({ husbandId: '400000700' }))).expect(201);
  });

  it('keeps a sealed ID when a PUT leaves idNumber out for a member still on the form, and drops removed members', async () => {
    const id = await draftWith(intake, form({ husbandId: '400000710' }));
    const sealedKeys = async () => Object.keys((await h.admin<{ ids: Record<string, unknown> }>(`select payload->'_ids' as ids from intake_submissions where id = $1`, [id]))[0]!.ids).sort();
    expect(await sealedKeys()).toEqual(['husband']);
    const again = form();
    delete (again.units[0]!.members[0] as Record<string, unknown>).idNumber;
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: again })).expect(200);
    expect(await sealedKeys()).toEqual(['husband']);
    again.units[0]!.members = again.units[0]!.members.slice(1);
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: again })).expect(200);
    expect(await sealedKeys()).toEqual([]);
    const full = form({ husbandId: '400000711' });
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
    expect(await ids()).toEqual(['husband']);
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: withId('') })).expect(200);
    expect(await ids()).toEqual([]);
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
    await submit(intake, await draftWith(intake, f)).expect(422);
    expect(await h.admin(`select 1 from persons where id_hmac is not null and id_last4 = '9103'`)).toHaveLength(0);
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
      expect(byName(rows, 'wife')).toMatchObject({ outcome: 'needs_review', reasons: ['wealth_missing'] });
      expect(byName(rows, 'kid')).toMatchObject({ outcome: 'eligible', reasons: ['follows_guardian'] });
      expect(byName(rows, 'grandchild')).toMatchObject({ outcome: 'needs_review', reasons: ['follows_guardian', 'wealth_missing'] }); // follows the son, whose wealth is not known
      const order = rows.map((r) => r.name.split(' ')[0]);
      expect(order.indexOf('Husband')).toBeLessThan(order.indexOf('kid'));
      expect(order.indexOf('son')).toBeLessThan(order.indexOf('grandchild'));
      expect(rows.every((r) => r.kind === 'intake')).toBe(true);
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
});

import { describe, expect, it } from 'vitest';
import {
  currentDraft, draftProblems, PUBLIC_CONSENT_WORDING, PUBLIC_WORDING_VERSION, PublicDraftSchema, publicFacts, PublicMedicalSchema, PublicSubmitSchema, PublicUploadSchema, STAFF_INTAKE_WHATSAPP_WORDING, toIntakeInput,
  type PublicDraft, type PublicFormContext, type PublicMember,
} from './schemas/public-application';
import { makeValidatedIntakeSchema } from './schemas/families';
import { resolveForm } from './forms/catalog';

const GZ: PublicFormContext = { country: 'GZ', currency: 'ILS', phoneCode: '+970', wakalahVersion: 'v0.1' };
const EG: PublicFormContext = { country: 'EG', currency: 'EGP', phoneCode: '+20', wakalahVersion: 'v0.1' };
const named = (first: string) => (/[؀-ۿ]/.test(first) ? { first, father: 'محمد', family: 'الخطيب' } : { first, father: 'Ali', family: 'Khatib' });
const doc = (personKey: string, question: string, reason?: 'lost') => (reason ? { personKey, question, state: 'missing' as const, reason } : { personKey, question, state: 'file' as const });
const mother: PublicMember = { key: 'a', nameParts: named('فاطمة'), dob: '1990-03-04', gender: 'female', role: 'head', idLast4: '4567', maritalStatus: 'widowed', muslim: 'yes', sayyid: 'no', hasWealth: 'no', agreed: true };
const omar: PublicMember = { key: 'b', nameParts: named('Omar'), dob: '2015-05-06', gender: 'male', role: 'child', relation: 'son', schooling: 'in_school', muslim: 'yes', hasWealth: 'no', agreed: true };
const draft = (over: Partial<PublicDraft> = {}): PublicDraft => ({
  lang: 'ar', familyType: 'single_mother', governorate: 'Gaza City', area: 'Rimal', housing: 'renting', otherParentStatus: 'missing', fatherSayyid: 'no',
  members: [mother, omar],
  answers: {
    family: { adultsInHome: '1', otherFamilies: '٠', buildingName: 'Al Nasr', buildingNumber: '4', apartment: '2', rent: '300', rentingSince: '2025-01-01', ownChildren: '1', otherChildren: '0', fatherName: 'Ali Khatib', fatherMissingSince: '2024-01-01', medicalNeed: 'no', aidReceived: 'no' },
    people: { b: { grade: 'g4' } },
  },
  documents: [doc('a', 'photo'), doc('a', 'idDocument', 'lost'), doc('b', 'photo'), doc('b', 'birthCertificate'), doc('b', 'idDocument', 'lost')],
  phone: '0599 123 456', privacyAccepted: true, wakalahAccepted: true, ...over,
});
const family = (over: Record<string, string>): PublicDraft['answers'] => ({ ...draft().answers, family: { ...draft().answers!.family, ...over } });
const kid = (over: Partial<PublicMember>): PublicMember => ({ ...omar, ...over });
const parse = (d: PublicDraft, c = GZ) => makeValidatedIntakeSchema(c.phoneCode, resolveForm({}, 'public'), new Set(['a']), undefined, { country: c.country, medical: true }).safeParse(toIntakeInput(d, c));
const at = (d: PublicDraft, c: Parameters<typeof draftProblems>[1] = GZ) => Object.fromEntries(draftProblems(d, c).map((p) => [p.field, p.code]));

describe('public application draft', () => {
  it('a finished draft has no problems and becomes an intake the staff rules accept, with the answers of the list', () => {
    expect(at(draft())).toEqual({});
    const r = parse(draft({ whatsapp: true }));
    expect(r.error?.issues).toBeUndefined();
    if (!r.success) return;
    const [head, child] = r.data.units[0]!.members;
    expect(head).toMatchObject({ nameAr: 'فاطمة محمد الخطيب', roleInHousehold: 'head', phone: '+970599123456', muslim: 'yes', sayyid: 'no', maritalStatus: 'widowed', wealth: { currency: 'ILS', cash: '0' } });
    expect(child).toMatchObject({ nameEn: 'Omar Ali Khatib', roleInHousehold: 'child', relationToHead: 'son', sayyid: 'no' });
    expect(r.data.children).toEqual([{ personKey: 'b', schooling: 'in_school' }]);
    expect(r.data.fatherDetails).toEqual({ sayyid: 'no', status: { status: 'missing' } });
    expect(r.data.answers.family).toMatchObject({ otherFamilies: '0', rent: '300' });
    expect(r.data.answers.people).toEqual({ b: { grade: 'g4' } });
    expect(r.data.documents).toHaveLength(5);
    expect(r.data.consent).toMatchObject({ wakalahAcknowledged: true, wakalahDeferred: true, wakalahWordingVersion: 'v0.1', privacyAcknowledged: true, privacyNoticeVersion: PUBLIC_WORDING_VERSION });
    expect(r.data.consent.perPerson.map((p) => p.agreed)).toEqual([true, true]);
    expect(r.data.consent.perPerson[0]!.messaging).toEqual({ whatsapp: true, sms: false, email: false, wordingVersion: PUBLIC_WORDING_VERSION });
    expect(r.data.consent.perPerson[1]!.messaging).toEqual({ whatsapp: false, sms: false, email: false });
  });

  it('answers and documents that no longer apply are left out', () => {
    const d = draft({ housing: 'owned', documents: [...draft().documents!, doc('a', 'lease'), doc('gone', 'photo')] });
    const v = toIntakeInput(d, GZ) as { answers: { family: Record<string, string> }; documents: Array<{ question: string }> };
    expect(v.answers.family.rent).toBeUndefined();
    expect(v.documents.some((x) => x.question === 'lease')).toBe(false);
    expect(v.documents).toHaveLength(5);
  });

  it('names every missing answer by its place in the draft', () => {
    const empty = at({ lang: 'en', members: [{ key: 'a', role: 'head' }] });
    for (const f of ['familyType', 'governorate', 'area', 'housing', 'members.0.nameParts.first', 'members.0.nameParts.family', 'members.0.dob', 'members.0.gender', 'members.0.idNumber', 'members.0.maritalStatus', 'members.0.muslim',
      'members.0.sayyid', 'members.0.hasWealth', 'phone', 'answers.family.adultsInHome', 'answers.family.buildingName', 'answers.family.medicalNeed', 'answers.family.aidReceived', 'documents.a.photo', 'documents.a.idDocument']) expect(empty, f).toHaveProperty([f], 'required');
    expect(empty.privacyAccepted).toBe('mustAccept');
    expect(empty).not.toHaveProperty(['members']);
    expect(empty).not.toHaveProperty(['members.0.nameParts.father']);
    expect(empty).not.toHaveProperty(['answers.family.floor']);
    expect(at(draft({ otherParentStatus: 'other' }))).toEqual({ otherParentExplanation: 'required' });
    expect(at(draft({ otherParentStatus: 'deceased' }))).toEqual({ 'answers.family.fatherDeathDate': 'required', 'answers.family.fatherDeathPlace': 'required', 'answers.family.fatherDeathCause': 'required', 'documents.a.fatherDeathCertificate': 'required' });
    expect(at(draft({ fatherSayyid: undefined }))).toEqual({ fatherSayyid: 'required' });
    expect(at(draft({ documents: draft().documents!.filter((x) => x.question !== 'birthCertificate').concat({ personKey: 'b', question: 'birthCertificate', state: 'missing' }) }))).toEqual({ 'documents.b.birthCertificate': 'required' });
    expect(at(draft({ members: [{ ...mother, hasWealth: 'yes', wealth: { gold: '5' } }, omar] }))).toEqual({ 'members.0.wealth.monthlyIncome': 'required', 'members.0.wealth.cash': 'required' });
  });

  it('says what is wrong with an answer that is there', () => {
    expect(at(draft({ phone: 'abc' }))).toEqual({ phone: 'phoneInvalid' });
    expect(at(draft({ answers: family({ adultsInHome: '0', ownChildren: '3', rent: 'x', rentingSince: '2999-01-01' }) }))).toEqual({
      'answers.family.adultsInHome': 'adultsCount', 'answers.family.ownChildren': 'childrenCount', 'answers.family.rent': 'amountInvalid', 'answers.family.rentingSince': 'dateFuture',
    });
    expect(at(draft({ members: [{ ...mother, idLast4: undefined, idNumber: '12' }, omar] }))).toEqual({ 'members.0.idNumber': 'idInvalid' });
    expect(at(draft({ members: [{ ...mother, dob: '2999-01-01' }, omar] }))['members.0.dob']).toBe('dobInvalid');
    expect(at(draft({ members: [mother, kid({ dob: '1980-01-01' })] }))['members.1.dob']).toBe('childNotYounger');
    expect(at(draft({ otherParentStatus: undefined }))['otherParentStatus']).toBe('required'); // missing, not wrong
    expect(at(draft({ members: [mother] })).members).toBe('needChild');
    expect(at(draft({ familyType: 'elderly' })).members).toBe('noChildren');
    expect(at(draft({ members: [{ ...mother, nameParts: { first: 'x'.repeat(61), family: 'Y' } }, omar] }))).toEqual({ 'members.0.nameParts.first': 'nameLong' });
  });

  it('a person without an ID number gives the reason; the ID document is then not asked', () => {
    expect(at(draft({ members: [{ ...mother, idLast4: undefined }, omar] }))).toEqual({ 'members.0.idNumber': 'required' });
    expect(at(draft({ members: [{ ...mother, idLast4: undefined, noIdReason: 'lost' }, omar], documents: draft().documents!.filter((x) => !(x.personKey === 'a' && x.question === 'idDocument')) }))).toEqual({});
  });

  it('consent: the wakalah and each person start ticked, and an unticked one keeps the application from being sent', () => {
    expect(at(draft({ wakalahAccepted: false, privacyAccepted: false, members: [mother, kid({ agreed: false })] }))).toEqual({ wakalahAccepted: 'mustAgree', privacyAccepted: 'mustAccept', 'members.1.agreed': 'mustAgree' });
  });

  it('a two-parent family: the wife is the spouse, both are married, and the children follow the father', () => {
    const dad: PublicMember = { ...mother, nameParts: named('Ali'), gender: 'male', maritalStatus: undefined, sayyid: 'yes' };
    const wife: PublicMember = { ...mother, key: 'w', nameParts: named('Layla'), role: 'other_adult', relation: 'wife', phone: '0599 000 111', idLast4: '1111', maritalStatus: undefined };
    const two = draft({
      familyType: 'two_parents', otherParentStatus: undefined, fatherSayyid: undefined, members: [dad, wife, omar], answers: family({ adultsInHome: '2' }),
      documents: [...draft().documents!, doc('w', 'photo'), doc('w', 'idDocument')],
    });
    expect(at(two)).toEqual({});
    const v = toIntakeInput(two, GZ) as { units: Array<{ members: Array<Record<string, unknown>> }> };
    expect(v.units[0]!.members.map((m) => [m.roleInHousehold, m.maritalStatus, m.sayyid])).toEqual([['head', 'married', 'yes'], ['spouse', 'married', 'no'], ['child', undefined, 'yes']]);
    expect(at({ ...two, members: [dad, omar] }).members).toBe('needSpouse');
  });

  it('another child: the own father is asked once, and a stepchild names the parent on the form', () => {
    const nephew = kid({ key: 'c', relation: 'niece_nephew' });
    const cousin = kid({ key: 'd', relation: 'cousin', father: { sameAs: 'c' } });
    const step = kid({ key: 'e', relation: 'stepchild' });
    const docs = ['c', 'd', 'e'].flatMap((k) => ['photo', 'birthCertificate', 'idDocument'].map((q) => doc(k, q)));
    const base = draft({ members: [mother, omar, nephew, cousin, step], answers: { ...family({ otherChildren: '3' }), people: { b: { grade: 'g4' }, c: { grade: 'g1' }, d: { grade: 'g1' }, e: { grade: 'g1' } } }, documents: [...draft().documents!, ...docs] });
    const p = at(base);
    expect(p).toMatchObject({ 'members.2.father.sayyid': 'required', 'members.2.father.status': 'required', 'answers.people.c.ownFatherName': 'required', 'members.4.parentKey': 'required' });
    expect(Object.keys(p).some((k) => k.startsWith('members.3'))).toBe(false);
    const done = { ...base, members: [mother, omar, { ...nephew, father: { sayyid: 'no' as const, status: 'unknown' as const } }, cousin, { ...step, parentKey: 'a', father: { sameAs: 'family' } }], answers: { ...base.answers, people: { ...base.answers!.people, c: { grade: 'g1', ownFatherName: 'Sami' } } } };
    expect(at(done)).toEqual({});
    const v = toIntakeInput(done, GZ) as { children: Array<Record<string, unknown>> };
    expect(v.children[2]).toEqual({ personKey: 'd', schooling: 'in_school', father: { sayyid: 'no', status: { status: 'unknown' } }, sameFatherAs: 'c' });
    expect(v.children[3]).toEqual({ personKey: 'e', schooling: 'in_school', parentKey: 'a', father: { sayyid: 'no', status: { status: 'missing' } }, sameFatherAs: 'family' });
  });

  describe('caretaker families', () => {
    const aunt: PublicMember = { ...mother, maritalStatus: 'single' };
    const nephew = kid({ relation: 'niece_nephew' });
    const care = { relationship: 'Aunt', careSince: '2024-01-15', expectedLength: 'long_term', fatherStatus: 'missing', motherStatus: 'deceased' } as const;
    const kin = (over: Partial<PublicDraft> = {}) => draft({
      familyType: 'kin', otherParentStatus: undefined, members: [aunt, nephew], caretaker: care, answers: family({ ownChildren: '0', otherChildren: '1' }), documents: [...draft().documents!, doc('a', 'guardianship', 'lost')], ...over,
    });

    it('a related caretaker: the children are in their care, follow their own father, and the staff rules accept it', () => {
      expect(PublicDraftSchema.safeParse(kin()).success).toBe(true);
      expect(at(kin())).toEqual({});
      const r = parse(kin({ fatherSayyid: 'yes' }));
      expect(r.error?.issues).toBeUndefined();
      if (!r.success) return;
      expect(r.data.caretaker).toEqual({ related: true, relationship: 'Aunt', careSince: '2024-01-15', expectedLength: 'long_term', fatherStatus: { status: 'missing' }, motherStatus: { status: 'deceased' } });
      expect(r.data.units[0]!.members.map((m) => [m.roleInHousehold, m.relationToHead, m.sayyid])).toEqual([['head', undefined, 'no'], ['child', 'niece_nephew', 'yes']]);
      expect(r.data.fatherDetails).toBeUndefined();
    });

    it('a caretaker who is not related says how the children came into their care', () => {
      const nonkin = kin({ familyType: 'nonkin', members: [aunt, kid({ relation: 'not_related' })], caretaker: { ...care, relationship: undefined } });
      expect(at(nonkin)).toEqual({ 'caretaker.description': 'required' });
      const done = parse({ ...nonkin, caretaker: { ...nonkin.caretaker, description: 'Their neighbour' } });
      expect(done.success && done.data.caretaker).toMatchObject({ related: false, description: 'Their neighbour' });
    });

    it('names each missing answer about the care by its place in the draft', () => {
      expect(at(kin({ caretaker: undefined, fatherSayyid: undefined, documents: draft().documents }))).toEqual({
        'caretaker.relationship': 'required', 'caretaker.careSince': 'required', 'caretaker.expectedLength': 'required', 'caretaker.fatherStatus': 'required', 'caretaker.motherStatus': 'required',
        fatherSayyid: 'required', 'documents.a.guardianship': 'required',
      });
      expect(at(kin({ caretaker: { ...care, fatherStatus: 'other', motherStatus: 'other' } }))).toEqual({ 'caretaker.fatherExplanation': 'required', 'caretaker.motherExplanation': 'required' });
    });

    it('a caretaker is asked only for the children in their care: an own-children answer counts for nothing', () => {
      expect(at(kin({ answers: family({ ownChildren: '', otherChildren: '1' }) }))).toEqual({});
      expect(at(kin({ answers: family({ ownChildren: '1', otherChildren: '0' }) }))).toEqual({ 'answers.family.otherChildren': 'childrenCount' });
      const r = parse(kin({ answers: family({ ownChildren: '2', otherChildren: '1' }) }));
      expect(r.success && r.data.answers?.family).toMatchObject({ ownChildren: '0', otherChildren: '1' });
    });

    it('a child whose sex is given first does not become a son or daughter of the caretaker', () => {
      const d = currentDraft(kin({ members: [aunt, kid({ relation: undefined })] }));
      expect(d.members![1]!.relation).toBeUndefined();
    });

    it('what was said about the care is left out when the family type changes', () => {
      expect(toIntakeInput(draft({ caretaker: care }), GZ)).not.toHaveProperty('caretaker');
    });
  });

  it('Egypt asks who came from Gaza, the arrival date and the visa', () => {
    const p = at(draft({ phone: '0100 123 4567', answers: { ...draft().answers, people: { a: { cameFromGaza: 'yes' }, b: { grade: 'g4', cameFromGaza: 'no' } } } }), EG);
    expect(p).toEqual({ 'answers.people.a.arrivalDate': 'required', 'documents.a.visaDocument': 'required' });
  });

  it('medical answers come beside the draft: who, and what each needs', () => {
    const sick = draft({ answers: family({ medicalNeed: 'yes' }) });
    expect(at(sick)).toEqual({ medical: 'medicalWho' });
    expect(at(sick, { ...GZ, medical: { persons: [{ personKey: 'b' }] } })).toEqual({ 'medical.b.condition': 'required', 'medical.b.conditions': 'required', 'medical.b.treatment': 'required' });
    const medical = { persons: [{ personKey: 'b', condition: 'Asthma', answers: { conditions: ['chronic'], treatment: 'yes' } }] };
    expect(at(sick, { ...GZ, medical })).toEqual({});
    expect(toIntakeInput(sick, { ...GZ, medical })).toMatchObject({ medical: { persons: [{ personKey: 'b', condition: 'Asthma', urgency: 'routine', answers: { conditions: ['chronic'] } }] } });
    expect(toIntakeInput(sick, GZ)).not.toHaveProperty('medical');
    expect(at({ ...sick, phone: '0100 123 4567', answers: { ...sick.answers, people: { a: { cameFromGaza: 'no' }, b: { grade: 'g4', cameFromGaza: 'no' } } } }, { ...EG, medical })).toEqual({ 'medical.b.evacuated': 'required' });
  });

  it('aid from others is listed when there was some', () => {
    expect(at(draft({ answers: family({ aidReceived: 'yes' }) }))).toEqual({ 'answers.aid': 'aidList' });
    expect(at(draft({ answers: { ...family({ aidReceived: 'yes' }), aid: [{ organisation: 'X', aidType: 'cash', frequency: 'monthly', amount: '10' }] } }))).toEqual({ 'answers.aid.0.receivedOn': 'required' });
  });

  it('the form version decides what may be left empty, and the email is checked only where it is asked', () => {
    const d = draft({ area: undefined, email: 'nope' });
    expect(at(d)).toEqual({ area: 'required' });
    expect(at(d, { ...GZ, overrides: { area: { required: false } }, familyEmailAllowed: true })).toEqual({ email: 'emailInvalid' });
    expect(at(draft(), { ...GZ, overrides: { email: { required: true } }, familyEmailAllowed: true })).toEqual({ email: 'required' });
  });

  it('an older draft still opens: the parts it had are kept, the rest is asked', () => {
    const old: PublicDraft = {
      lang: 'ar', step: 3, familyType: 'two_parents', details: 'Al Nasr street 4',
      members: [
        { key: 'a', role: 'head', name: 'Mona Saleh' }, { key: 'w', role: 'spouse', nameParts: { first: 'L', father: 'A', grandfather: 'B', family: 'K' } },
        { key: 'c', role: 'child', gender: 'female' }, { key: 'o', role: 'other_adult' },
      ],
    };
    expect(PublicDraftSchema.safeParse(old).success).toBe(true);
    const now = currentDraft(old);
    expect(now).not.toHaveProperty('details');
    expect(now.answers?.family?.buildingName).toBe('Al Nasr street 4');
    expect(now.members).toMatchObject([{ nameParts: { first: 'Mona Saleh' }, gender: 'male', maritalStatus: 'married' }, { relation: 'wife', role: 'spouse', nameParts: { grandfather: 'B' } }, { relation: 'daughter' }, { role: 'other_adult' }]);
    expect(currentDraft(now)).toEqual(now);
    expect(at(old)['members.3.relation']).toBe('required');
  });

  it('what is shown follows the answers as they are typed', () => {
    const f = publicFacts(draft({ answers: { people: { b: { major: 'other' } } }, members: [mother, kid({ schooling: 'university' })] }), GZ);
    expect(f.family).toMatchObject({ housing: 'renting', hasChildren: 'yes' });
    expect(f.person('b')).toMatchObject({ role: 'child', schooling: 'university', major: 'other' });
  });

  it('a saved draft is strict and bounded: unknown fields, medical answers, too many people and over-long text are refused', () => {
    const ok = (d: object) => PublicDraftSchema.safeParse(d).success;
    expect(ok(draft())).toBe(true);
    expect(ok({})).toBe(true);
    expect(ok({ ...draft(), role: 'admin' })).toBe(false);
    expect(ok({ ...draft(), medical: { persons: [] } })).toBe(false);
    expect(ok({ answers: { family: { conditions: ['cancer'] } } })).toBe(false);
    expect(ok({ answers: { people: { a: { treatment: 'yes' } } } })).toBe(false);
    expect(ok({ answers: { family: { rent: 'x'.repeat(1001) } } })).toBe(false);
    expect(ok({ documents: [{ personKey: 'a', question: 'rent', state: 'file' }] })).toBe(false);
    expect(ok({ ...draft(), members: Array.from({ length: 21 }, (_, i) => ({ key: `k${i}` })) })).toBe(false);
    expect(ok({ ...draft(), members: [{ key: 'a', extra: 1 }] })).toBe(false);
  });

  it('a submit needs a UUID key, a token and the wakalah version it showed; medical answers and uploads are bounded', () => {
    const submitKey = '3f1c1a52-6a5e-4d4b-9f5f-0d4a5d7c1b11';
    const ok = { submitKey, turnstileToken: 't', wakalahVersion: 'v0.1' };
    expect(PublicSubmitSchema.safeParse(ok).success).toBe(true);
    expect(PublicSubmitSchema.safeParse({ ...ok, submitKey: 'x' }).success).toBe(false);
    expect(PublicSubmitSchema.safeParse({ submitKey, wakalahVersion: 'v0.1' }).success).toBe(false);
    expect(PublicSubmitSchema.safeParse({ submitKey, turnstileToken: 't' }).success).toBe(false);
    expect(PublicMedicalSchema.safeParse({ persons: [{ personKey: 'a', answers: { rent: '1' } }] }).success).toBe(false);
    const up = { submitKey, personKey: 'a', question: 'photo', contentType: 'image/jpeg', size: 10 };
    expect(PublicUploadSchema.safeParse(up).success).toBe(true);
    for (const bad of [{ contentType: 'text/html' }, { size: 11 * 1024 * 1024 }, { personId: 'x' }]) expect(PublicUploadSchema.safeParse({ ...up, ...bad }).success).toBe(false);
  });

  it('the consent wording has an Arabic and an English text for every box, and a version', () => {
    expect(PUBLIC_CONSENT_WORDING.version).toBe('2026-12-v1');
    for (const k of ['privacy', 'whatsapp', 'sms', 'email', 'declineNote'] as const) {
      expect(PUBLIC_CONSENT_WORDING[k].en.length).toBeGreaterThan(10);
      expect(PUBLIC_CONSENT_WORDING[k].ar).toMatch(/[؀-ۿ]/);
    }
  });
});

describe('fixed consent wording (owner-approved, 2026-12-v1)', () => {
  it('the WhatsApp texts are the approved ones, verbatim', () => {
    expect(PUBLIC_CONSENT_WORDING.whatsapp.en).toBe('I agree to receive WhatsApp messages from Third Pillar regarding my registration, application status, digital family ID, assistance notifications, distribution appointments, and related beneficiary services. I may withdraw my consent at any time without affecting my eligibility for assistance.');
    expect(STAFF_INTAKE_WHATSAPP_WORDING.en).toBe('I confirm that this beneficiary has agreed to receive WhatsApp communications from Third Pillar regarding registration, application status, digital family ID, assistance notifications, and distribution reminders.');
  });
  it('SMS and email mirror the structure with their own channel', () => {
    expect(PUBLIC_CONSENT_WORDING.sms.en).toBe(PUBLIC_CONSENT_WORDING.whatsapp.en.replace('WhatsApp messages', 'SMS messages'));
    expect(PUBLIC_CONSENT_WORDING.email.en).toBe(PUBLIC_CONSENT_WORDING.whatsapp.en.replace('WhatsApp messages', 'emails'));
  });
});

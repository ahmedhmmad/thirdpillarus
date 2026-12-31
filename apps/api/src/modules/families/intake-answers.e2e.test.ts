import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentAnswer, IntakeAnswers } from '@bms/shared';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
interface Over { family?: IntakeAnswers; people?: Record<string, IntakeAnswers>; aid?: IntakeAnswers[]; documents?: DocumentAnswer[]; housing?: string }

let seq = 0;
/** A mother, her son and a married daughter. */
function form(o: Over = {}) {
  seq += 1;
  const person = (key: string, x: Record<string, unknown>) => named({ key, nameEn: `${key} answers${seq}`, muslim: 'yes', sayyid: 'no', ...x });
  const members = [
    person('mother', { dob: '1980-01-01', gender: 'female', roleInHousehold: 'head', maritalStatus: 'widowed', idNumber: `55000${1000 + seq}`, phone: `0598 ${100000 + seq}` }),
    person('kid', { dob: '2016-03-03', gender: 'male', roleInHousehold: 'child' }),
    person('daughter', { dob: '2003-04-04', gender: 'female', roleInHousehold: 'child', maritalStatus: 'married' }),
  ];
  return {
    familyType: 'single_mother',
    units: [{ key: 'u1', headKey: 'mother', members }],
    address: { governorate: 'Gaza', area: 'Rimal' },
    housing: o.housing ?? 'renting',
    fatherDetails: { status: { status: 'deceased' } },
    children: [{ personKey: 'kid', schooling: 'in_school' }],
    answers: { family: o.family ?? {}, people: o.people ?? {}, ...(o.aid ? { aid: o.aid } : {}) },
    documents: o.documents ?? [],
    consent: {
      privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true,
      perPerson: members.map((m) => ({ personKey: m.key, agreed: true })),
    },
  };
}

describe('the answers of the registration form', () => {
  let h: H;
  let gz: string;
  let intake: Session;
  let manager: Session;
  const inGz = (r: ReturnType<H['post']>) => r.set('x-country-id', gz);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    intake = await h.login(await h.newUser([[gz, 'intake_only']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  const send = async (o: Over = {}, s: Session = intake) => {
    const d = (await inGz(h.post('/api/intake/drafts', s, {})).expect(201)).body.id as string;
    const payload = completeIntake(form(o) as unknown as Parameters<typeof completeIntake>[0], { country: 'GZ' });
    await inGz(h.put(`/api/intake/drafts/${d}`, s, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d}/submit`, s, {})).set('Idempotency-Key', randomUUID()).expect(201);
    return { id: d, householdIds: res.body.householdIds as string[], uploads: res.body.uploads as Array<{ personKey: string; question: string }> };
  };
  const page = async (household: string) => (await inGz(h.get(`/api/households/${household}`, manager)).expect(200)).body;

  it('are kept with the family and the person they are about, and shown on the family page', async () => {
    const { householdIds } = await send({ family: { adultsInHome: '2', buildingName: 'Omar St', rent: '500' }, people: { kid: { grade: 'g3' }, mother: { working: 'no' } } });
    const pages = await Promise.all(householdIds.map(page));
    const own = pages.find((p) => p.members.some((m: { nameEn: string }) => m.nameEn.startsWith('mother')));
    expect(own.address).toMatchObject({ governorate: 'Gaza', area: 'Rimal', buildingName: 'Omar St' });
    expect(own.housing).toMatchObject({ type: 'renting', answers: { rent: '500' } });
    const of = (k: string) => own.members.find((m: { nameEn: string }) => m.nameEn.startsWith(k));
    expect(of('mother').answers).toMatchObject({ working: 'no' });
    expect(of('kid').answers).toMatchObject({ grade: 'g3' });
  });

  it('the answer to "would you rent?" reaches the rent rule, on Program fit and in the nightly check', async () => {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('RENT-FORM', 'إيجار', 'Rent') returning id`);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1, $2)`, [p!.id, gz]);
    await h.admin(`insert into program_rules (program_id, rules) values ($1, $2::jsonb)`, [p!.id, JSON.stringify([{ field: 'needsRent', op: 'is', value: true }])]);
    for (const [said, fit, nightly] of [['yes', 'strong', true], ['no', undefined, false], ['unsure', 'possible', null]] as const) {
      const { householdIds } = await send({ housing: 'displaced', family: { wouldRent: said } });
      const id = (await h.admin<{ id: string }>(`select household_id as id from persons where household_id = any ($1::uuid[]) and name_en like 'mother%'`, [householdIds]))[0]!.id;
      const programs = (await inGz(h.get(`/api/households/${id}/program-fit`, manager)).expect(200)).body.programs as Array<{ programId: string; strength: string }>;
      await h.admin(`update households set status = 'active' where id = $1`, [id]);
      const [job] = await h.admin<{ would_rent: boolean | null }>(`select would_rent from app.suggestion_households(null, 1000) where id = $1`, [id]);
      expect({ said, fit: programs.find((x) => x.programId === p!.id)?.strength, nightly: job!.would_rent }).toEqual({ said, fit, nightly });
    }
  });

  it('a form with an answer missing is refused, and every missing field is named', async () => {
    const d = (await inGz(h.post('/api/intake/drafts', intake, {})).expect(201)).body.id as string;
    const payload = completeIntake(form() as unknown as Parameters<typeof completeIntake>[0], { country: 'GZ' }) as unknown as { answers: { family: IntakeAnswers }; documents: DocumentAnswer[] };
    delete payload.answers.family.adultsInHome;
    payload.documents = payload.documents.filter((x) => !(x.personKey === 'kid' && x.question === 'photo'));
    await inGz(h.put(`/api/intake/drafts/${d}`, intake, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d}/submit`, intake, {})).set('Idempotency-Key', randomUUID()).expect(422);
    const paths = (res.body.issues as Array<{ path: Array<string | number> }>).map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['answers.family.adultsInHome', 'documents.kid.photo']));
  });

  it('aid from other charities becomes entries of the family, with how often and for whom', async () => {
    const { householdIds } = await send({
      family: { aidReceived: 'yes' },
      aid: [{ organisation: 'Red Crescent', aidType: 'cash', frequency: 'monthly', amount: '100', receivedOn: '2026-11-01', stillReceiving: 'yes', givenTo: 'kid' }],
    });
    const rows = await h.admin<{ organisation: string; frequency: string; given: string | null }>(
      `select e.organisation, e.frequency, p.name_en as given from outside_aid_entries e left join persons p on p.id = e.given_to_person_id where e.household_id = any($1)`, [householdIds]);
    expect(rows).toEqual([{ organisation: 'Red Crescent', frequency: 'monthly', given: expect.stringMatching(/^kid/) }]);
    const list = await Promise.all(householdIds.map(async (id) => (await inGz(h.get(`/api/households/${id}/outside-aid`, manager)).expect(200)).body.items));
    expect(list.flat()).toEqual([expect.objectContaining({ aidType: 'cash', frequency: 'monthly', givenToName: expect.objectContaining({ en: expect.stringMatching(/^kid/) }) })]);
  });

  it('a married child whose own form comes later leaves a task for staff', async () => {
    const { householdIds } = await send({ people: { daughter: { completion: 'later', followUpNote: 'Call in January' } } });
    const items = await h.admin<{ note: string }>(`select note from review_items where kind = 'application_needed' and household_id = any($1)`, [householdIds]);
    expect(items).toEqual([{ note: 'Call in January' }]);
  });

  describe('the files the form says it has', () => {
    const PNG = Buffer.from('not really a picture');
    const ask = (s: Session, id: string, body: object) => inGz(h.post(`/api/intake/drafts/${id}/files`, s, { contentType: 'image/png', size: PNG.length, ...body }));
    const confirm = (s: Session, id: string, doc: string) => inGz(h.post(`/api/intake/drafts/${id}/files/${doc}/confirm`, s, {}));
    const put = (url: string) => h.files.put(decodeURIComponent(url.replace('memory://put/', '').split('?')[0]!), PNG, 'image/png');
    const photo: DocumentAnswer[] = [{ personKey: 'kid', question: 'photo', state: 'file' }];

    it('are sent by the person who sent the form, also with intake permission only, once each', async () => {
      const { id, uploads } = await send({ documents: photo });
      expect(uploads).toEqual([expect.objectContaining({ personKey: 'kid', question: 'photo' })]);
      const a = (await ask(intake, id, { personKey: 'kid', question: 'photo' }).expect(201)).body as { documentId: string; uploadUrl: string };
      put(a.uploadUrl);
      await confirm(intake, id, a.documentId).expect(201);
      expect(await h.admin(`select status from documents where id = $1`, [a.documentId])).toEqual([{ status: 'uploaded' }]);
      expect((await ask(intake, id, { personKey: 'kid', question: 'photo' }).expect(409)).body.error).toBe('intake_upload_complete');
    });

    it('nothing else can be sent: another question or person, by someone else, or a day later', async () => {
      const { id } = await send({ documents: photo });
      await ask(intake, id, { personKey: 'kid', question: 'birthCertificate' }).expect(404);
      await ask(intake, id, { personKey: 'mother', question: 'photo' }).expect(404);
      const other = await h.login(await h.newUser([[gz, 'intake_only']]));
      await ask(other, id, { personKey: 'kid', question: 'photo' }).expect(404);
      const theirs = await send({ documents: photo }, other);
      const doc = (await ask(other, theirs.id, { personKey: 'kid', question: 'photo' }).expect(201)).body.documentId as string;
      await confirm(intake, id, doc).expect(404);
      await h.admin(`update intake_submissions set submitted_at = now() - interval '25 hours' where id = $1`, [id]);
      expect((await ask(intake, id, { personKey: 'kid', question: 'photo' }).expect(409)).body.error).toBe('intake_uploads_closed');
    });

    it('several photos of the damage, up to five', async () => {
      const { id } = await send({ housing: 'damaged', documents: [{ personKey: 'mother', question: 'damagePhotos', state: 'file' }] });
      const ids = new Set<string>();
      for (let i = 0; i < 5; i += 1) {
        const a = (await ask(intake, id, { personKey: 'mother', question: 'damagePhotos' }).expect(201)).body as { documentId: string; uploadUrl: string };
        put(a.uploadUrl);
        await confirm(intake, id, a.documentId).expect(201);
        ids.add(a.documentId);
      }
      expect(ids.size).toBe(5);
      await ask(intake, id, { personKey: 'mother', question: 'damagePhotos' }).expect(409);
    });
  });
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IntakeFileCompleteSchema, IntakeFilePresignSchema, IntakeKitSchema, makeValidatedIntakeSchema, SyncBatchSchema, SyncResultSchema, type IntakeFileDecl, type IntakeKit, type IntakeSyncItem } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { intakePhone, sha, type IntakePhone } from '../../../test/intake-phone';

type H = Awaited<ReturnType<typeof startHarness>>;
type Kit = Extract<IntakeKit, { wipe: null }>;
interface Sent {
  requests: Array<{ method: string; path: string; contentType: string | null; country: string | null; body: unknown }>;
  files: Record<string, string>;
}
interface Answers { note: string; kit: Kit; sync?: unknown; presign?: unknown; complete?: unknown }

const DIR = path.resolve(__dirname, '../../../../field/test/journey');
const ANSWERS = path.join(DIR, 'recorded_intake_answers.json');
const SENT = path.join(DIR, 'recorded_intake_sent.json');
const RECORD = process.env.RECORD_INTAKE_JOURNEY === '1';
const read = <T>(file: string) => JSON.parse(readFileSync(file, 'utf8')) as T;

/** The names and kinds of everything in a value, without the values: a new wording is no change of the contract. */
const shape = (v: unknown): unknown =>
  Array.isArray(v) ? [...new Set(v.map((x) => JSON.stringify(shape(x))))].sort()
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]))
      : v === null ? 'null' : typeof v;

/** Where every answer of a payload is. */
const leaves = (v: unknown, at = ''): string[] =>
  v !== null && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => leaves(x, `${at}.${k}`)) : [at];

/** What the app does with a kit: everything but the ids, the time and the words of the texts. */
const facts = (k: Kit | null) => k && [shape(k), k.form, k.holdsMedical, k.phoneCode, k.currency, k.countryCode, k.wakalah.label, k.privacyNotice.version, k.messaging.version, k.documentTypes.map((t) => t.nameEn)];

/**
 * One family registered on the phone, start to end (plan 2026-12-25, Task 15). The two halves are held to one contract by two files:
 * the app's journey test (`apps/field/test/journey/intake_journey_test.dart`) replays the answers of the real API from
 * recorded_intake_answers.json, and this test sends the real API exactly what the app sent (recorded_intake_sent.json). Only what a
 * database or a day decides is put in its place: the ids of the country and the document types, the phone and the time of the signature.
 *
 * To record again after a change of the contract, with RECORD_INTAKE_JOURNEY=1: this test (for the kit), the app's, and this one again.
 */
describe('field intake journey', () => {
  let h: H;
  let gz: string;
  let phone: IntakePhone, kit: Kit;
  let manager: Session, both: Session;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const save = (change: Partial<Answers>) => {
    const old = existsSync(ANSWERS) ? read<Answers>(ANSWERS) : {};
    writeFileSync(ANSWERS, `${JSON.stringify({ ...old, note: 'Written by apps/api/src/modules/field/intake-journey.e2e.test.ts (RECORD_INTAKE_JOURNEY=1). Answers of the real API; no real data.', ...change }, null, 2)}\n`);
  };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    // Also a Country Manager, so that only having registered the family stands between this person and approving it.
    phone = await intakePhone(h, gz, [[gz, 'case_worker'], [gz, 'country_manager']]);
    await phone.override(gz, 'medical', 'grant');
    both = await h.login(phone.u);
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const r = await phone.get('/api/field/intake/kit');
    expect(r.status).toBe(200);
    kit = r.body as Kit;
    // One that says the same stays: what the app sent names its ids.
    const old = existsSync(ANSWERS) ? read<Answers>(ANSWERS).kit : null;
    if (RECORD && JSON.stringify(facts(old)) !== JSON.stringify(facts(kit))) save({ kit });
  }, 120_000);
  afterAll(() => h?.stop());

  it('the kit the phone was tested with is the one the server gives', () => {
    const recorded = read<Answers>(ANSWERS).kit;
    expect(IntakeKitSchema.parse(kit)).toEqual(kit); // nothing beside the contract
    expect(facts(recorded)).toEqual(facts(kit));
    expect(recorded.holdsMedical).toBe(true);
  });

  it('what the phone sent is received, reviewed by another person and approved, and its evidence opens', async () => {
    const recorded = read<Answers>(ANSWERS);
    const was = recorded.kit;
    let text = readFileSync(SENT, 'utf8').replaceAll(was.countryId, gz);
    for (const t of was.documentTypes) text = text.replaceAll(t.id, kit.documentTypes.find((x) => x.nameEn === t.nameEn)!.id);
    const sent = JSON.parse(text) as Sent;
    const of = (p: string) => sent.requests.filter((r) => r.path === p);
    const [sync, ...more] = of('/api/field/sync');
    expect(more).toEqual([]);

    // The contract of the whole request, read as the schema of the shared code reads it: nothing is dropped or changed by it.
    const batch = sync!.body as { batchId: string; deviceId: string; items: [IntakeSyncItem] };
    expect(SyncBatchSchema.parse(batch)).toEqual(batch);
    const item = batch.items[0];
    const { intake } = item;
    const known = new Set(leaves(makeValidatedIntakeSchema(was.phoneCode, was.form.questions, undefined, new Date(intake.signedAt), { country: was.countryCode, medical: true }).parse(intake.payload)));
    expect(leaves(intake.payload).filter((x) => !known.has(x))).toEqual([]); // the server has a place for every answer
    expect(sync!.contentType).toMatch(/^application\/json/);
    expect(intake.formVersion).toBe(was.form.version);
    const consent = (intake.payload as { consent: { wakalahWordingVersion: string; privacyNoticeVersion: string } }).consent;
    expect([consent.wakalahWordingVersion, consent.privacyNoticeVersion]).toEqual([was.wakalah.label, was.privacyNotice.version]);

    intake.signedAt = new Date().toISOString();
    const send = () => phone.post('/api/field/sync', { ...batch, deviceId: phone.device });
    const accepted = await send();
    expect([accepted.status, accepted.body]).toEqual([201, { items: [{ id: intake.id, status: 'accepted' }] }]);
    expect(SyncResultSchema.parse(accepted.body)).toEqual(accepted.body);
    expect((await send()).body).toEqual({ items: [{ id: intake.id, status: 'replay' }] });

    // Every answer the phone took is with the family.
    const [s] = await h.admin<{ household_ids: string[]; flags: string[] }>(`select household_ids, flags from intake_submissions where id = $1`, [intake.id]);
    expect([s!.household_ids.length, s!.flags]).toEqual([1, []]);
    const household = s!.household_ids[0]!;
    expect((await h.admin(`select status, intake_source, family_type, case_worker_id, address, housing ->> 'type' as housing from households where id = $1`, [household]))[0]).toEqual({
      status: 'pending_review', intake_source: 'staff', family_type: 'two_parents', case_worker_id: phone.u.id, 
      address: { governorate: 'Journey Governorate', area: 'Journey Area', buildingName: 'Journey Street', buildingNumber: '5', apartment: '7', details: 'Journey Street, building 5, flat 7' }, housing: 'renting',
    });
    const people = await h.admin<{ id: string; name_en: string; dob: string; role: string }>(`select id, name_en, dob::text as dob, role_in_household as role from persons where household_id = $1 order by dob`, [household]);
    expect(people.map((p) => [p.name_en, p.dob, p.role])).toEqual([
      ['Sami Ahmad Journeytest', '1985-04-05', 'head'], ['Huda Mahmoud Journeytest', '1988-09-30', 'spouse'], ['Nour Sami Journeytest', '2018-02-03', 'child'],
    ]);
    const [father, mother, child] = people.map((p) => p.id) as [string, string, string];
    expect(await h.admin(`select person_id from medical_needs where person_id = any($1)`, [people.map((p) => p.id)])).toEqual([{ person_id: child }]);
    const slots = await h.admin<{ person_id: string; status: string; missing_reason: string | null }>(`select person_id, status, missing_reason from documents where person_id = any($1)`, [people.map((p) => p.id)]);
    const who = (id: string) => (id === father ? 'father' : id === mother ? 'mother' : 'child');
    expect(slots.map((d) => `${who(d.person_id)} ${d.status} ${d.missing_reason ?? '-'}`).sort()).toEqual([
      'child missing never_had', 'child missing other', 'child requested -', // the ID, the portrait, and the birth certificate it has a photo of
      'father missing other', 'father requested -',
      'mother missing lost', 'mother missing other',
    ]);
    expect(await h.admin(`select organisation, aid_type, frequency from outside_aid_entries where household_id = $1`, [household])).toEqual([{ organisation: 'Journey charity', aid_type: 'food', frequency: 'monthly' }]);

    // The files, request by request as the phone sent them.
    const get = (p: string, who = manager) => inC(h.get(p, who));
    const wakalah = async (person: string) => (await get(`/api/persons/${person}/wakalah`).expect(200)).body as Array<{ id: string; evidence: string }>;
    const own = { father: (await wakalah(father))[0]!, mother: (await wakalah(mother))[0]!, child: (await wakalah(child))[0]! };
    expect([own.father.evidence, own.mother.evidence, own.child.evidence]).toEqual(['waiting', 'waiting', 'waiting']);
    const declared = new Map(intake.files.map((f) => [f.id, f as IntakeFileDecl]));
    expect([...declared.values()].map((f) => f.kind).sort()).toEqual(['consent_signature', 'consent_strokes', 'consent_thumbprint', 'document', 'document']);
    const uploads = sent.requests.filter((r) => r.path.startsWith('/api/field/intake/files/') || r.path.startsWith('(storage)/'));
    expect(uploads).toHaveLength(declared.size * 3);
    let presigned: unknown, completed: unknown;
    for (let i = 0; i < uploads.length; i += 3) {
      const [presign, put, complete] = uploads.slice(i, i + 3) as [Sent['requests'][0], Sent['requests'][0], Sent['requests'][0]];
      const id = (presign.body as { fileId: string }).fileId;
      expect([presign.path, put.path, put.method, complete.path]).toEqual(['/api/field/intake/files/presign', `(storage)/${id}`, 'PUT', '/api/field/intake/files/complete']);
      expect(IntakeFilePresignSchema.parse(presign.body)).toEqual(presign.body);
      expect(IntakeFileCompleteSchema.parse(complete.body)).toEqual(complete.body);
      expect([presign.country, complete.country]).toEqual([gz, gz]);
      const p = await phone.post(presign.path, presign.body as object);
      expect(p.status).toBe(201);
      presigned = p.body;
      // The link is signed for this type and size, so the PUT has to carry exactly them.
      const signed = h.files.puts.at(-1)!;
      const bytes = Buffer.from(sent.files[id]!, 'base64');
      expect([put.contentType, bytes.length, sha(bytes)]).toEqual([signed.contentType, signed.size, declared.get(id)!.sha256]);
      h.files.put(signed.key, bytes, put.contentType!);
      const c = await phone.post(complete.path, complete.body as object);
      expect([c.status, c.body]).toEqual([200, { ok: true }]);
      completed = c.body;
    }
    if (RECORD) save({ sync: accepted.body, presign: presigned, complete: completed });
    const answers = read<Answers>(ANSWERS);
    expect(shape(answers.sync)).toEqual(shape(accepted.body));
    expect(shape(answers.presign)).toEqual(shape(presigned));
    expect(answers.complete).toEqual(completed);

    // The reviewer sees the evidence: the father's signature also stands for the child.
    for (const [person, w, kind] of [[father, own.father, 'consent_signature'], [child, own.child, 'consent_signature'], [mother, own.mother, 'consent_thumbprint']] as const) {
      const x = await get(`/api/persons/${person}/wakalah/${w.id}/evidence`).expect(200);
      expect(x.body).toEqual({ files: [{ kind, status: 'received', url: expect.stringContaining('memory://get/') }] });
    }
    expect(await h.admin(`select person_id, status from documents where person_id = any($1) and s3_key is not null order by person_id`, [people.map((p) => p.id)]))
      .toEqual([father, child].sort().map((person_id) => ({ person_id, status: 'uploaded' })));

    const [application] = await h.admin<{ id: string }>(`select id from review_items where household_id = $1 and kind = 'application'`, [household]);
    const listed = ((await get('/api/review?kind=application&limit=100').expect(200)).body.items as Array<{ id: string; flags: string[]; filesWaiting: number }>).find((x) => x.id === application!.id);
    expect(listed).toMatchObject({ flags: [], filesWaiting: 0 });
    const [program] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('JRN','JRN','JRN') returning id`);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [program!.id, gz]);
    const approve = (who: Session) => inC(h.post(`/api/review/${application!.id}/decision`, who, {
      decision: 'approve', programIds: [program!.id], meeting: { date: new Date().toISOString().slice(0, 10), method: 'in_person' },
    })).set('Idempotency-Key', randomUUID());
    const refused = await approve(both).expect(403);
    expect(refused.body.error).toBe('own_intake');
    const done = await approve(manager);
    expect([done.status, done.body.household]).toEqual([201, { id: household, status: 'active', refCode: expect.stringMatching(/^TP-GZ-/) }]);
  });
});

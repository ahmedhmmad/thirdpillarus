import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntakeFileDecl } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { fileOf, intakeItem, intakePhone, motherForm, type IntakePhone } from '../../../test/intake-phone';

type H = Awaited<ReturnType<typeof startHarness>>;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const STROKES = Buffer.from('{"s":[]}');
const SIGNATURE = { scopes: ['rent'], consentMethod: 'signature' };
const THUMB = { scopes: ['orphan'], consentMethod: 'thumbprint' };

/** What staff see on the web of a registration that came from a phone: the consent evidence and the notes for the reviewer. */
describe('a phone registration on the web', () => {
  let h: H;
  let gz: string, wb: string, birth: string, viewerId: string;
  let manager: Session, viewer: Session, intakeOnly: Session, other: Session;
  let n = 540000000;
  let photos = 0;
  const jpeg = () => Buffer.from(`photo ${++photos}`);
  const registered = async (files: IntakeFileDecl[], over: { wakalah?: Record<string, Record<string, unknown>>; item?: object; form?: object } = {}) => {
    const p = await intakePhone(h, gz, [[gz, 'intake_only']]);
    await p.kit();
    const x = intakeItem(gz, { ...motherForm(String(++n), over.wakalah ? { wakalah: over.wakalah } : {}), ...over.form }, { files, ...over.item });
    expect((await p.send(x)).body.items).toMatchObject([{ id: x.intake.id, status: 'accepted' }]);
    const people = await h.admin<{ id: string; key: string; household: string }>(`select q.id, split_part(q.name_en, ' ', 1) as key, q.household_id as household from persons q join intake_submissions s on q.household_id = any(s.household_ids) where s.id = $1`, [x.intake.id]);
    return { p, id: x.intake.id, person: Object.fromEntries(people.map((q) => [q.key, q.id])), household: people[0]!.household };
  };
  const upload = async (p: Pick<IntakePhone, 'post'>, f: IntakeFileDecl, bytes: Buffer) => {
    expect((await p.post('/api/field/intake/files/presign', { fileId: f.id, sha256: f.sha256, size: f.size, contentType: f.contentType })).status).toBe(201);
    const [{ s3_key }] = await h.admin<{ s3_key: string }>(`select s3_key from intake_files where id = $1`, [f.id]) as [{ s3_key: string }];
    h.files.put(s3_key, bytes, f.contentType);
    expect((await p.post('/api/field/intake/files/complete', { fileId: f.id })).status).toBe(200);
    return s3_key;
  };
  const get = (path: string, s: Session, country = gz) => h.get(path, s).set('x-country-id', country);
  const list = async (person: string) => (await get(`/api/persons/${person}/wakalah`, viewer).expect(200)).body as Array<{ id: string; evidence: string | null }>;
  const evidence = (person: string, wakalah: string, s = viewer, country = gz) => get(`/api/persons/${person}/wakalah/${wakalah}/evidence`, s, country);
  const views = (wakalah: string) => h.admin<{ user_id: string; context: Record<string, unknown> }>(`select user_id, context from audit_log where action = 'document_view' and context->>'wakalahId' = $1`, [wakalah]);
  const item = async (household: string) => {
    const r = await get('/api/review?kind=application&limit=100', manager).expect(200);
    return (r.body.items as Array<{ household: { id: string }; flags: string[]; filesWaiting: number }>).find((i) => i.household.id === household)!;
  };

  beforeAll(async () => {
    h = await startHarness();
    [gz, wb] = [h.country('GZ'), h.country('WB')];
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const v = await h.newUser([[gz, 'view_only']]);
    viewerId = v.id;
    viewer = await h.login(v);
    intakeOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
    other = await h.login(await h.newUser([[wb, 'country_manager']]));
    birth = (await h.admin<{ id: string }>(`select id from document_types where name_en = 'Birth Certificate'`))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('the evidence of a wakalah waits on the phone, then opens, and every opening is in the audit log', async () => {
    const files = [fileOf('mother', 'consent_signature', PNG), fileOf('mother', 'consent_strokes', STROKES)];
    const r = await registered(files, { wakalah: { mother: SIGNATURE, elder: SIGNATURE } });
    const own = (await list(r.person.mother!))[0]!;
    const child = (await list(r.person.elder!))[0]!;
    expect([own.evidence, child.evidence]).toEqual(['waiting', 'waiting']);
    const waiting = await evidence(r.person.mother!, own.id).expect(200);
    expect(waiting.body).toEqual({ files: [{ kind: 'consent_signature', status: 'waiting', url: null }] });
    expect(waiting.headers['cache-control']).toBe('no-store');
    expect(await views(own.id)).toHaveLength(0); // there was nothing to see

    await upload(r.p, files[1]!, STROKES); // the strokes alone are not the picture
    expect((await list(r.person.mother!))[0]!.evidence).toBe('waiting');
    const key = await upload(r.p, files[0]!, PNG);
    expect([(await list(r.person.mother!))[0]!.evidence, (await list(r.person.elder!))[0]!.evidence]).toEqual(['received', 'received']);
    expect(await views(own.id)).toHaveLength(0); // the list shows no picture

    // the signer's own wakalah and the one they signed for a minor open the same picture
    for (const [person, wakalah] of [[r.person.mother!, own.id], [r.person.elder!, child.id]] as const) {
      const x = await evidence(person, wakalah).expect(200);
      expect(x.body).toEqual({ files: [{ kind: 'consent_signature', status: 'received', url: expect.stringContaining(encodeURIComponent(key)) }] });
      expect(await views(wakalah)).toEqual([{ user_id: viewerId, context: { wakalahId: wakalah, personId: person, householdId: r.household, countryId: gz, area: 'wakalah' } }]);
    }
    expect(h.files.gets.at(-1)).toEqual({ key, filename: `${files[0]!.id}.png` });
  });

  it('a thumbprint opens as a photo; a wakalah recorded on the web has no evidence', async () => {
    const thumb = jpeg();
    const file = fileOf('mother', 'consent_thumbprint', thumb);
    const r = await registered([file], { wakalah: { mother: THUMB } });
    await upload(r.p, file, thumb);
    const [w] = await list(r.person.mother!);
    expect((await evidence(r.person.mother!, w!.id)).body.files).toEqual([{ kind: 'consent_thumbprint', status: 'received', url: expect.stringContaining('memory://get/') }]);
    expect(h.files.gets.at(-1)!.filename).toBe(`${file.id}.jpg`);
    const worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const web = await h.post(`/api/persons/${r.person.mother}/wakalah`, worker, { ...SIGNATURE, wordingVersion: 'v0.1' }).set('x-country-id', gz).expect(201);
    expect((await list(r.person.mother!)).find((x) => x.id === web.body[0].id)!.evidence).toBeNull();
    expect((await evidence(r.person.mother!, web.body[0].id)).body).toEqual({ files: [] });
  });

  it('refused without records; another country, another person and an unknown wakalah are not found', async () => {
    const file = fileOf('mother', 'consent_signature', PNG);
    const r = await registered([file, fileOf('mother', 'consent_strokes', STROKES)], { wakalah: { mother: SIGNATURE } });
    await upload(r.p, file, PNG);
    const [w] = await list(r.person.mother!);
    await evidence(r.person.mother!, w!.id, intakeOnly).expect(403);
    const answers = [
      await evidence(r.person.mother!, w!.id, other, wb), await evidence(r.person.elder!, w!.id), await evidence(r.person.mother!, r.id),
    ].map((x) => [x.status, x.body.error]);
    expect(answers).toEqual([[404, 'wakalah_not_found'], [404, 'wakalah_not_found'], [404, 'wakalah_not_found']]);
    await evidence(r.person.mother!, w!.id, other).expect(403); // their country is not this one
    expect(await views(w!.id)).toHaveLength(0);
  });

  it('the review item carries the flags and how many files are still on the phone; neither blocks a decision', async () => {
    const [a, b] = [jpeg(), jpeg()];
    const files = [fileOf('mother', 'consent_signature', PNG), fileOf('mother', 'consent_strokes', STROKES), fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth)];
    const r = await registered(files, {
      wakalah: { mother: SIGNATURE }, form: { medical: { persons: [{ personKey: 'elder', condition: 'Hidden probe', urgency: 'urgent', evacuated: false }] } },
      item: { signedAt: new Date(Date.now() - 400 * 24 * 3_600_000).toISOString() },
    });
    expect(await item(r.household)).toMatchObject({ flags: ['clock_gap', 'medical_not_saved'], filesWaiting: 3 }); // the strokes are nothing a reviewer opens
    await upload(r.p, files[2]!, a);
    expect((await item(r.household)).filesWaiting).toBe(2);
    const review = (await h.admin<{ id: string }>(`select id from review_items where household_id = $1 and kind = 'application'`, [r.household]))[0]!.id;
    const denied = await h.post(`/api/review/${review}/decision`, manager, { decision: 'deny', reason: 'criteria' }).set('x-country-id', gz).set('Idempotency-Key', review);
    expect([denied.status, denied.body.error]).toEqual([201, undefined]);
  });

  it('nothing is noted for a registration without flags and files, for one from the web, or on another kind of item', async () => {
    const r = await registered([]);
    expect(await item(r.household)).toMatchObject({ flags: [], filesWaiting: 0 });
    const flagged = await registered([fileOf('elder', 'document', jpeg(), birth)], {
      form: { missingDocuments: [{ personKey: 'elder', documentTypeId: birth, reason: 'lost' }] }, item: { signedAt: new Date(Date.now() - 400 * 24 * 3_600_000).toISOString() },
    });
    const all = (await get('/api/review?limit=100', manager).expect(200)).body.items as Array<{ kind: string; household: { id: string }; flags: string[]; filesWaiting: number }>;
    expect(Object.fromEntries(all.filter((i) => i.household.id === flagged.household).map((i) => [i.kind, [i.flags, i.filesWaiting]]))).toEqual({ application: [['clock_gap'], 1], missing_documents: [[], 0], zakat_review: [[], 0] });
    const web = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'pending_review','two_parents','staff','ar') returning id`, [gz]))[0]!.id;
    await h.admin(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2)`, [gz, web]);
    expect(await item(web)).toMatchObject({ flags: [], filesWaiting: 0 });
  });
});

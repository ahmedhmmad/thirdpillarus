import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { ID_NUMBERS, type IdNumbers } from '../../platform/id-number';
import { withTx } from '../../platform/tx';
import { IntakeService } from '../families/intake.service';
import { ConsentService } from '../messaging/consent.service';
import { newToken, type H } from './public-fixtures';

const ORIGIN = 'http://localhost:5173';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('the private link to send missing documents', () => {
  let h: H;
  let gz: string;
  let staffId: string;
  let staff: Session;
  let n = 0;
  const types: Record<string, string> = {};
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const call = (path: 'open' | 'upload' | 'confirm', body: object) => h.withOrigin(h.http().post(`/api/public/apply/documents/${path}`)).set('x-bms-client-ip', `198.51.100.${(++n % 250) + 1}`).set('Origin', ORIGIN).send(body);
  const emails = (hh: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1 and channel = 'email' order by created_at, id`, [hh]);
  const mark = (personId: string, type: string) => inGz(h.post(`/api/persons/${personId}/documents/missing`, staff, { documentTypeId: types[type], reason: 'lost' })).expect(201);
  const documents = (hh: string) => h.admin<Row>(`select * from documents where household_id = $1 order by created_at, id`, [hh]);
  const settings = (s: object) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify(s)]);

  /** A mother who gave an email address, and her son. */
  async function family(lang: 'ar' | 'en' = 'en') {
    const email = `mother${randomUUID().slice(0, 8)}@example.org`;
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff',$2) returning id`, [gz, lang]);
    const person = async (role: string, en: string, ar: string) => (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender) values ($1,$2,$3,$4,$5,'1990-01-01','female') returning id`, [gz, x!.id, role, en, ar]))[0]!.id;
    const head = await person('head', 'Mona Test', 'منى اختبار');
    const child = await person('child', 'Omar Test', 'عمر اختبار');
    await withTx({ userId: staffId, countryIds: [gz], requestId: 'r' }, (tx) => h.app.get(ConsentService, { strict: false }).record(tx, { personId: head, contact: { email }, status: 'granted', purposes: ['application_updates'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
    return { hh: x!.id, head, child, email };
  }
  /** The code in the link of an email, as the worker reads it. */
  async function codeOf(email: Row): Promise<string> {
    const id = String(email.vars.linkRef).replace('upload:', '');
    const [l] = await h.admin<Row>(`select token_ciphertext from upload_links where id = $1`, [id]);
    return h.app.get<IdNumbers>(ID_NUMBERS, { strict: false }).open(l!.token_ciphertext as Buffer, `token:upload:${id}`);
  }
  async function asked(lang: 'ar' | 'en' = 'en', kinds: Array<['head' | 'child', string]> = [['child', 'Birth Certificate']]) {
    const f = await family(lang);
    for (const [who, type] of kinds) await mark(f[who], type);
    return { ...f, token: await codeOf((await emails(f.hh))[0]!) };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    const m = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [m.id, gz]);
    staff = await h.login(m);
    for (const t of await h.admin<{ id: string; name_en: string }>(`select id, name_en from document_types`)) types[t.name_en] = t.id;
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    await h.admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,'additional_document',true,'immediate')`, [gz]);
  });
  afterAll(() => h?.stop());
  beforeEach(() => settings({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00', familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+970 59 000 0000' }));

  it('papers marked missing one after the other: one email to the head, a few minutes later, with one sealed link', async () => {
    const f = await family();
    await mark(f.child, 'Birth Certificate');
    await mark(f.head, 'Lease Agreement');
    const rows = await emails(f.hh);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'additional_document', person_id: f.head, email: f.email, status: 'queued' });
    expect(new Date(rows[0]!.not_before as string).getTime()).toBeGreaterThan(Date.now() + 8 * 60_000);
    const links = await h.admin<Row>(`select *, expires_at - issued_at = interval '14 days' as fortnight from upload_links where household_id = $1`, [f.hh]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ fortnight: true });
    expect(JSON.stringify(rows[0])).not.toContain('tp1.');
  });

  it('no email goes: no link is made', async () => {
    await settings({ familyEmailAllowed: false });
    const f = await family();
    await mark(f.child, 'Birth Certificate');
    expect(await emails(f.hh)).toHaveLength(0);
    expect(await h.admin(`select 1 from upload_links where household_id = $1`, [f.hh])).toHaveLength(0);
  });

  it('a medical document: no email, and it is never on the page', async () => {
    const f = await family();
    await mark(f.child, 'Surgical Records');
    expect(await emails(f.hh)).toHaveLength(0);
    await mark(f.child, 'Birth Certificate');
    const res = await call('open', { token: await codeOf((await emails(f.hh))[0]!) }).expect(200);
    expect(res.body.documents).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toContain('Surgical');
  });

  it('opens with the kind of document and a first name, and nothing else', async () => {
    const f = await asked('ar');
    const res = await call('open', { token: f.token }).expect(200);
    const [d] = await documents(f.hh);
    expect(res.body).toEqual({ language: 'ar', helpline: '+970 59 000 0000', documents: [{ id: d!.id, name: { ar: expect.any(String), en: 'Birth Certificate' }, person: { ar: 'عمر', en: 'Omar' } }] });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('a file goes in: checked against storage, the document is there, the review item closes, and the page no longer asks for it', async () => {
    const f = await asked();
    const [d] = await documents(f.hh);
    const body = Buffer.from('a birth certificate');
    const up = (await call('upload', { token: f.token, documentId: d!.id, contentType: 'application/pdf', size: body.length }).expect(200)).body as { documentId: string; uploadUrl: string };
    expect(up).toEqual({ documentId: d!.id, uploadUrl: expect.any(String) });

    // nothing reached storage: refused, and the page still offers the document
    expect((await call('confirm', { token: f.token, documentId: d!.id }).expect(409)).body).toMatchObject({ code: 'upload_not_arrived', message: { en: expect.any(String), ar: expect.any(String) } });
    expect((await call('open', { token: f.token }).expect(200)).body.documents).toHaveLength(1);

    h.files.put((await documents(f.hh))[0]!.s3_key as string, body);
    await call('confirm', { token: f.token, documentId: d!.id }).expect(200);
    await call('confirm', { token: f.token, documentId: d!.id }).expect(200); // the answer was lost: asking again is fine
    expect((await documents(f.hh))[0]).toMatchObject({ status: 'uploaded', size_bytes: String(body.length) });
    expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'missing_documents' and status = 'open'`, [f.hh])).toHaveLength(0);
    expect((await call('open', { token: f.token }).expect(200)).body.documents).toEqual([]);
    expect((await call('upload', { token: f.token, documentId: d!.id, contentType: 'application/pdf', size: 5 }).expect(409)).body.code).toBe('upload_not_expected');
  });

  it('another family\'s document, a wrong type or a file too large is refused', async () => {
    const f = await asked();
    const other = await asked();
    const [theirs] = await documents(other.hh);
    const [mine] = await documents(f.hh);
    await call('upload', { token: f.token, documentId: theirs!.id, contentType: 'application/pdf', size: 5 }).expect(409);
    await call('confirm', { token: f.token, documentId: theirs!.id }).expect(409);
    await call('upload', { token: f.token, documentId: mine!.id, contentType: 'text/html', size: 5 }).expect(422);
    await call('upload', { token: f.token, documentId: mine!.id, contentType: 'application/pdf', size: 11 * 1024 * 1024 }).expect(422);
    expect((await documents(other.hh))[0]).toMatchObject({ status: 'missing' });
  });

  it('expired, unknown and paused links say why; a digital ID is not an upload link', async () => {
    const f = await asked();
    await h.admin(`update upload_links set issued_at = now() - interval '15 days', expires_at = now() - interval '1 day' where household_id = $1`, [f.hh]);
    for (const p of ['open', 'upload', 'confirm'] as const) {
      const [d] = await documents(f.hh);
      const body = { token: f.token, ...(p === 'open' ? {} : { documentId: d!.id }), ...(p === 'upload' ? { contentType: 'application/pdf', size: 5 } : {}) };
      expect((await call(p, body).expect(410)).body).toMatchObject({ code: 'link_expired', language: 'en', helpline: '+970 59 000 0000', message: { en: expect.stringContaining('14 days'), ar: expect.any(String) } });
    }
    expect((await call('open', { token: newToken() }).expect(404)).body).toEqual({ code: 'link_not_valid', message: { en: expect.any(String), ar: expect.any(String) } });
    const live = await asked();
    await h.withOrigin(h.http().post('/api/public/digital-id')).set('x-bms-client-ip', '203.0.113.9').send({ token: live.token }).expect(404);
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      expect((await call('open', { token: live.token }).expect(409)).body.code).toBe('uploads_paused');
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });

  it('only from our own page, and never with the code in the address', async () => {
    const f = await asked();
    const away = await h.withOrigin(h.http().post('/api/public/apply/documents/open')).set('Origin', 'https://evil.example').send({ token: f.token }).expect(403);
    expect(away.body.code).toBe('bad_origin');
    const res = await h.withOrigin(h.http().post(`/api/public/apply/documents/open?token=${f.token}`)).set('Origin', ORIGIN).send({ token: f.token }).expect(400);
    expect(res.body.code).toBe('token_in_url');
  });

  it('"application received" carries a link only when the family said a document is missing', async () => {
    const received = async (status: 'missing' | 'requested') => {
      const f = await family();
      await h.admin(`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason) values ($1,$2,$3,$4,'general',$5,$6)`, [gz, f.hh, f.child, types['Birth Certificate'], status, status === 'missing' ? 'lost' : null]);
      await withTx({ userId: staffId, countryIds: [gz], requestId: 'r' }, (tx) => h.app.get(IntakeService, { strict: false }).queueApplicationReceived(tx, [f.hh]));
      return (await emails(f.hh))[0]!;
    };
    const m = await received('missing');
    expect(m).toMatchObject({ purpose: 'application_received', vars: { linkRef: expect.stringMatching(/^upload:/) } });
    await call('open', { token: await codeOf(m) }).expect(200);
    expect((await received('requested')).vars).toEqual({}); // its file is on the way
  });
});

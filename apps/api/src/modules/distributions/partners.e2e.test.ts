import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('partners and program funders', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let admin: Session;
  let manager: Session;
  let wbManager: Session;
  let worker: Session;
  let finance: Session;
  let program: string;
  let mouType: string;
  let otherType: string;
  let household: string;
  let person: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c: string) => r.set('x-country-id', c);
  const full = {
    name: 'Al-Noor Foundation', type: 'foundation', country: 'Jordan', address: 'Amman', contactName: 'Sam', contactEmail: 'sam@example.org', contactPhone: '+962 1',
  };

  /** An uploaded document row of the given type (the upload itself is Phase 2's). */
  const uploaded = async (typeId: string, partnerId: string, status = 'uploaded') =>
    (await h.admin<{ id: string }>(
      `insert into documents (country_id, partner_id, document_type_id, area, s3_key, size_bytes, content_type, sha256, uploaded_at, status)
       values ($1,$2,$3,'general',$4,10,'application/pdf',$5,now(),$6) returning id`,
      [gz, partnerId, typeId, `k-${randomUUID()}`, 'a'.repeat(64), status]))[0]!.id;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    wbManager = await h.login(await h.newUser([[wb, 'country_manager']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    program = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('FUND1','x','Orphans') returning id`))[0]!.id;
    mouType = (await h.admin<{ id: string }>(`select id from document_types where name_en = 'MOU'`))[0]!.id;
    otherType = (await h.admin<{ id: string }>(`select id from document_types where name_en = 'Birth Certificate'`))[0]!.id;
    household = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, household]))[0]!.id;
  });
  afterAll(() => h?.stop());

  it('saves a draft with only a name and type, and activates a complete partner', async () => {
    const draft = (await inC(h.post('/api/partners', manager, { name: 'Draft Co', type: 'company' }), gz).expect(201)).body;
    expect(draft).toMatchObject({ name: 'Draft Co', status: 'draft', contactEmail: null, programIds: [] });
    const active = (await inC(h.patch(`/api/partners/${draft.id}`, manager, { ...full, status: 'active' }), gz).expect(200)).body;
    expect(active).toMatchObject({ status: 'active', contactEmail: 'sam@example.org' });
    await inC(h.post('/api/partners', manager, { ...full, status: 'active' }), gz).expect(201);
  });

  it('refuses an active partner without a contact email with partner_incomplete naming the field', async () => {
    const { contactEmail: _c, ...rest } = full;
    const res = await inC(h.post('/api/partners', manager, { ...rest, status: 'active' }), gz).expect(422);
    expect(res.body).toMatchObject({ error: 'partner_incomplete', params: { fields: 'contactEmail', missing: ['contactEmail'] } });
    const draft = (await inC(h.post('/api/partners', manager, { ...rest }), gz).expect(201)).body;
    const res2 = await inC(h.patch(`/api/partners/${draft.id}`, manager, { status: 'active' }), gz).expect(422);
    expect(res2.body.error).toBe('partner_incomplete');
    // an active partner cannot lose a required field either
    const ok = (await inC(h.post('/api/partners', manager, { ...full, name: 'Keeps contact', status: 'active' }), gz).expect(201)).body;
    const res3 = await inC(h.patch(`/api/partners/${ok.id}`, manager, { contactName: ' ' }), gz).expect(422);
    expect(res3.body.error).toBe('validation_failed');
    await inC(h.post('/api/partners', manager, { ...full, contactEmail: 'not-an-email' }), gz).expect(422);
  });

  it('is readable from both countries, writable by holders of partners only', async () => {
    const p = (await inC(h.post('/api/partners', manager, { ...full, name: 'Both countries' }), gz).expect(201)).body;
    const fromWb = await inC(h.get(`/api/partners/${p.id}`, wbManager), wb).expect(200);
    expect(fromWb.body).toMatchObject({ id: p.id, name: 'Both countries', documents: [], programs: [] });
    expect((await inC(h.get('/api/partners?q=both&limit=200', wbManager), wb).expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(p.id);
    await inC(h.patch(`/api/partners/${p.id}`, wbManager, { name: 'Both countries (edited)' }), wb).expect(200);
    // Case Workers read (they hold distributions) but cannot write
    await inC(h.get(`/api/partners/${p.id}`, worker), gz).expect(200);
    const res = await inC(h.post('/api/partners', worker, full), gz).expect(403);
    expect(res.body).toMatchObject({ error: 'permission_denied', missingPermission: 'partners' });
    await inC(h.get('/api/partners', finance), gz).expect(403);
    await inC(h.get(`/api/partners/${randomUUID()}`, manager), gz).expect(404);
  });

  it('makes a second MOU active and the first previous in one call', async () => {
    const p = (await inC(h.post('/api/partners', manager, full), gz).expect(201)).body;
    const d1 = await uploaded(mouType, p.id);
    const d2 = await uploaded(mouType, p.id);
    const first = (await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: d1, signedOn: '2026-01-01' }), gz).expect(201)).body;
    expect(first).toMatchObject({ docType: 'mou', state: 'active', signedOn: '2026-01-01' });
    const second = (await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: d2 }), gz).expect(201)).body;
    expect(second.state).toBe('active');
    const detail = (await inC(h.get(`/api/partners/${p.id}`, manager), gz).expect(200)).body;
    expect(detail.documents.map((d: { id: string; state: string }) => [d.id, d.state])).toEqual([[second.id, 'active'], [first.id, 'previous']]);
    // another kind is its own slot
    const d3 = await uploaded(mouType, p.id);
    await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'tax_exemption', documentId: d3 }), gz).expect(201);
    expect((await inC(h.get(`/api/partners/${p.id}`, manager), gz)).body.documents.filter((d: { state: string }) => d.state === 'active')).toHaveLength(2);
  });

  it('refuses a file that is not a partner document, is not uploaded, or does not exist', async () => {
    const p = (await inC(h.post('/api/partners', manager, full), gz).expect(201)).body;
    const wrong = await uploaded(otherType, p.id);
    const res = await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: wrong }), gz).expect(422);
    expect(res.body).toMatchObject({ error: 'partner_document_type' });
    const pending = await uploaded(mouType, p.id, 'pending_upload');
    await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: pending }), gz).expect(409);
    await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: randomUUID() }), gz).expect(404);
    await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'nope', documentId: wrong }), gz).expect(422);
    await inC(h.post(`/api/partners/${p.id}/documents`, worker, { docType: 'mou', documentId: wrong }), gz).expect(403);
    expect((await inC(h.get(`/api/partners/${p.id}`, manager), gz)).body.documents).toEqual([]);
  });

  it('lets a System Admin link partners to a program, replacing the set, and not a Case Worker', async () => {
    const a = (await inC(h.post('/api/partners', admin, { ...full, name: 'Funder A' }), gz).expect(201)).body;
    const b = (await inC(h.post('/api/partners', admin, { ...full, name: 'Funder B' }), gz).expect(201)).body;
    const set = (ids: string[], who = admin) => inC(h.put(`/api/programs/${program}/partners`, who, { partnerIds: ids }), gz);
    expect((await set([a.id, b.id]).expect(200)).body.partnerIds.sort()).toEqual([a.id, b.id].sort());
    const detail = (await inC(h.get(`/api/partners/${a.id}`, admin), gz)).body;
    expect(detail.programs).toMatchObject([{ id: program, code: 'FUND1' }]);
    await set([b.id]).expect(200);
    expect((await inC(h.get(`/api/partners/${a.id}`, admin), gz)).body.programIds).toEqual([]);
    expect((await inC(h.get(`/api/partners/${b.id}`, admin), gz)).body.programIds).toEqual([program]);
    await set([]).expect(200);
    expect((await h.admin(`select 1 from program_partners where program_id = $1`, [program]))).toHaveLength(0);
    const denied = await set([a.id], worker).expect(403);
    expect(denied.body).toMatchObject({ missingPermission: 'programs' });
    await set([randomUUID()]).expect(404);
    await inC(h.put(`/api/programs/${randomUUID()}/partners`, admin, { partnerIds: [] }), gz).expect(404);
    await set([a.id, a.id]).expect(422);
  });

  it('answers the partnership snapshot (empty until allocations exist)', async () => {
    const p = (await inC(h.post('/api/partners', admin, { ...full, name: 'Snap' }), gz).expect(201)).body;
    await inC(h.put(`/api/programs/${program}/partners`, admin, { partnerIds: [p.id] }), gz).expect(200);
    const snap = (await inC(h.get(`/api/partners/${p.id}/snapshot`, worker), gz).expect(200)).body;
    expect(snap).toMatchObject({ distributions: [], families: 0, people: 0, usdTotal: '0' });
    expect(snap.programs).toMatchObject([{ id: program }]);
  });

  it('clears the registration id and the media link with null, also on an active partner', async () => {
    const p = (await inC(h.post('/api/partners', manager, { ...full, registrationId: 'REG-1', mediaUrl: 'https://drive.google.com/d/x', status: 'active' }), gz).expect(201)).body;
    const res = await inC(h.patch(`/api/partners/${p.id}`, manager, { registrationId: null, mediaUrl: null }), gz).expect(200);
    expect(res.body).toMatchObject({ registrationId: null, mediaUrl: null, name: full.name, status: 'active' });
    await inC(h.patch(`/api/partners/${p.id}`, manager, { name: null }), gz).expect(422);
  });

  it('gives a short-lived link to the partner\'s own file under partners, audited, and 404 for another partner\'s file', async () => {
    const p = (await inC(h.post('/api/partners', manager, full), gz).expect(201)).body;
    const q = (await inC(h.post('/api/partners', manager, { ...full, name: 'Other partner' }), gz).expect(201)).body;
    const mine = await uploaded(mouType, p.id);
    const theirs = await uploaded(mouType, q.id);
    await inC(h.post(`/api/partners/${p.id}/documents`, manager, { docType: 'mou', documentId: mine }), gz).expect(201);
    await inC(h.post(`/api/partners/${q.id}/documents`, manager, { docType: 'mou', documentId: theirs }), gz).expect(201);
    const ok = await inC(h.get(`/api/partners/${p.id}/documents/${mine}/url`, admin), gz).expect(200);
    expect(ok.body.url).toBeTruthy();
    const miss = await inC(h.get(`/api/partners/${p.id}/documents/${theirs}/url`, manager), gz).expect(404);
    expect(miss.body).toMatchObject({ error: 'document_not_found' });
    await inC(h.get(`/api/partners/${p.id}/documents/${randomUUID()}/url`, manager), gz).expect(404);
    await inC(h.get(`/api/partners/${p.id}/documents/${mine}/url`, worker), gz).expect(403);
    const rows = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'document_view' and context ->> 'partnerId' = $1`, [p.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.context).toMatchObject({ documentId: mine, area: 'partner' });
  });
});

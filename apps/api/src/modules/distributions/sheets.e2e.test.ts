import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string };

describe('print sheet and signed sheets', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let today: string;
  let worker: Session;
  let wbWorker: Session;
  let manager: Session;
  let partnerManager: Session;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c = gz) => r.set('x-country-id', c);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Winter cash', status: 'scheduled', date: today, startTime: '09:00', endTime: '13:30', locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  const add = (d: string, ids: string[]) => idem(inC(h.post(`/api/distributions/${d}/recipients`, worker, { ids }))).expect(201);
  const sheet = (d: string, s: Session = worker, c = gz) => inC(h.get(`/api/distributions/${d}/sheet`, s), c);

  async function household(ref: string, headName: string, phone?: string): Promise<{ hh: string; head: string }> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, ref]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [gz, hh!.id, headName]);
    if (phone) {
      const [n] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [phone]);
      await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, n!.id]);
    }
    return { hh: hh!.id, head: p!.id };
  }
  const child = async (hh: string, name: string) =>
    (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child',$3) returning id`, [gz, hh, name]))[0]!.id;

  /** A signed sheet file already in the (memory) store, owned by the distribution. */
  async function upload(d: string, s: Session = worker): Promise<string> {
    const up = (await inC(h.post(`/api/distributions/${d}/signed-sheets/upload`, s, { contentType: 'application/pdf', size: 10 })).expect(201)).body as { documentId: string; uploadUrl: string };
    h.files.put(`docs/${gz}/distribution/${d}/${up.documentId}`, Buffer.alloc(10), 'application/pdf');
    return up.documentId;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    wbWorker = await h.login(await h.newUser([[wb, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    partnerManager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Orphan Care',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('a household distribution prints the head with no guardian value, ordered by reference, phone or null', async () => {
    const d = await dist();
    const b = await household('HH-B-0002', 'Beta Head');
    const a = await household('HH-A-0001', 'Alpha Head', '+970599111222');
    await add(d.id, [b.hh, a.hh]);
    const res = await sheet(d.id).expect(200);
    expect(res.body.kind).toBe('general');
    expect(res.body.rows).toEqual([
      { n: 1, ref: 'HH-A-0001', guardianName: null, beneficiaryName: 'Alpha Head', phone: '+970599111222' },
      { n: 2, ref: 'HH-B-0002', guardianName: null, beneficiaryName: 'Beta Head', phone: null },
    ]);
    expect(res.body.distribution).toMatchObject({
      title: 'Winter cash', programNameEn: 'Orphan Care', programNameAr: 'برنامج', date: today, startTime: '09:00', endTime: '13:30',
      locationName: 'Hall', locationAddress: 'Main St', count: { number: 2, unit: 'household' },
    });
  });

  it('a person distribution puts the guardian next to each child, ordered by reference then child', async () => {
    const d = await dist({ unit: 'person' });
    const g2 = await household('HH-P-0002', 'Guardian Two');
    const g1 = await household('HH-P-0001', 'Guardian One', '+970599333444');
    const z = await child(g1.hh, 'Zaid');
    const m = await child(g1.hh, 'Maha');
    const k = await child(g2.hh, 'Kareem');
    await add(d.id, [k, z, m]);
    const res = await sheet(d.id).expect(200);
    expect(res.body.kind).toBe('person');
    expect(res.body.rows.map((r: { n: number; ref: string; guardianName: string; beneficiaryName: string; phone: string | null }) => [r.n, r.ref, r.guardianName, r.beneficiaryName, r.phone])).toEqual([
      [1, 'HH-P-0001', 'Guardian One', 'Maha', '+970599333444'],
      [2, 'HH-P-0001', 'Guardian One', 'Zaid', '+970599333444'],
      [3, 'HH-P-0002', 'Guardian Two', 'Kareem', null],
    ]);
    expect(res.body.distribution.count).toEqual({ number: 3, unit: 'person' });
  });

  it('writes one sheet_printed audit row per call with the count and no names or phones', async () => {
    const d = await dist();
    const f = await household('HH-AUD-0001', 'Secretname Person', '+970599555666');
    await add(d.id, [f.hh]);
    await sheet(d.id).expect(200);
    await sheet(d.id).expect(200);
    const rows = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'sheet_printed' and context ->> 'distributionId' = $1`, [d.id]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.context).toEqual({ distributionId: d.id, countryId: gz, count: 1 });
    expect(JSON.stringify(rows)).not.toMatch(/Secretname|970599555666/);
  });

  it('refuses a Case Worker of another country, and an unknown distribution in this one', async () => {
    const d = await dist();
    const res = await sheet(d.id, wbWorker, gz).expect(403);
    expect(res.body).toMatchObject({ error: 'country_not_allowed', params: {} });
    expect(res.body.message).toContain('Ask a Country Manager');
    await sheet(d.id, wbWorker, wb).expect(404);
    await sheet(randomUUID()).expect(404);
    await inC(h.get(`/api/distributions/${d.id}/signed-sheets`, wbWorker), gz).expect(403);
  });

  it('uploads, attaches and lists a signed sheet; a second file stays listed behind it after removal', async () => {
    const d = await dist();
    const doc1 = await upload(d.id);
    const attached = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc1 })).expect(201)).body;
    expect(attached).toMatchObject({ documentId: doc1, contentType: 'application/pdf', size: 10, removedAt: null });
    const again = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc1 })).expect(201)).body;
    expect(again.id).toBe(attached.id);
    const doc2 = await upload(d.id);
    const second = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc2 })).expect(201)).body;
    await inC(h.del(`/api/distributions/${d.id}/signed-sheets/${attached.id}`, worker)).expect(204);
    const list = (await inC(h.get(`/api/distributions/${d.id}/signed-sheets`, worker)).expect(200)).body as { id: string; removedAt: string | null }[];
    expect(list.map((s) => s.id)).toEqual([second.id, attached.id]);
    expect(list[1]!.removedAt).not.toBeNull();
    // the document row is kept
    expect(await h.admin(`select id from documents where id = $1`, [doc1])).toHaveLength(1);
    // removing again is a no-op; an unknown sheet is 404 with its code
    await inC(h.del(`/api/distributions/${d.id}/signed-sheets/${attached.id}`, worker)).expect(204);
    const missing = await inC(h.del(`/api/distributions/${d.id}/signed-sheets/${randomUUID()}`, worker)).expect(404);
    expect(missing.body).toMatchObject({ error: 'sheet_not_found' });
    // a removed file cannot come back
    const back = await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc1 })).expect(409);
    expect(back.body).toMatchObject({ error: 'sheet_removed' });
  });

  it('refuses a document of another type, one that belongs to a household, and another distribution\'s file with document_not_signed_sheet', async () => {
    const d = await dist();
    const other = await dist();
    const f = await household('HH-DOC-0001', 'Doc Head');
    const [t] = await h.admin<{ id: string }>(`select id from document_types where name_en = 'Other Document'`);
    const mk = async (owner: string, args: unknown[], type: string, area: string) =>
      (await h.admin<{ id: string }>(
        `insert into documents (country_id, ${owner}, document_type_id, area, s3_key, size_bytes, content_type, sha256, uploaded_at, status)
         values ($1, ${args.map((_, i) => `$${i + 4}`).join(',')}, $2, $3, $${args.length + 4}, 10, 'application/pdf', $${args.length + 5}, now(), 'uploaded') returning id`,
        [gz, type, area, ...args, `k-${randomUUID()}`, 'a'.repeat(64)]))[0]!.id;
    const wrongType = await mk('distribution_id', [d.id], t!.id, 'general');
    const hhDoc = await mk('household_id, person_id', [f.hh, f.head], t!.id, 'general');
    const foreign = await upload(other.id);
    for (const documentId of [wrongType, hhDoc, foreign]) {
      const res = await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId })).expect(422);
      expect(res.body).toMatchObject({ error: 'document_not_signed_sheet', params: {} });
    }
    const unknown = await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: randomUUID() })).expect(404);
    expect(unknown.body).toMatchObject({ error: 'document_not_found' });
  });

  it('attaching to a closed distribution closes the without-sheet alert; removing the last one brings it back', async () => {
    const d = await dist();
    await h.admin(`update distributions set status = 'closed', closed_at = now(), closed_without_sheet = true where id = $1`, [d.id]);
    const doc = await upload(d.id);
    const s = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc })).expect(201)).body;
    expect((await h.admin<{ f: boolean }>(`select closed_without_sheet as f from distributions where id = $1`, [d.id]))[0]!.f).toBe(false);
    await inC(h.del(`/api/distributions/${d.id}/signed-sheets/${s.id}`, worker)).expect(204);
    expect((await h.admin<{ f: boolean }>(`select closed_without_sheet as f from distributions where id = $1`, [d.id]))[0]!.f).toBe(true);
  });

  it('keeps signed sheets in their country and behind the distributions permission', async () => {
    const d = await dist();
    const doc = await upload(d.id);
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, wbWorker, { documentId: doc }), gz).expect(403);
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, wbWorker, { documentId: doc }), wb).expect(404);
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets/upload`, wbWorker, { contentType: 'application/pdf', size: 10 }), wb).expect(404);
  });

  it('a partner file goes through the same upload path, owned by the partner', async () => {
    const partner = (await inC(h.post('/api/partners', partnerManager, { name: 'Al-Noor', type: 'foundation' })).expect(201)).body;
    const [mou] = await h.admin<{ id: string }>(`select id from document_types where name_en = 'MOU'`);
    const up = (await inC(h.post(`/api/partners/${partner.id}/documents/upload`, partnerManager, { documentTypeId: mou!.id, contentType: 'application/pdf', size: 10 })).expect(201)).body;
    const [row] = await h.admin<{ partner_id: string; household_id: string | null; country_id: string; status: string }>(`select partner_id, household_id, country_id, status from documents where id = $1`, [up.documentId]);
    expect(row).toEqual({ partner_id: partner.id, household_id: null, country_id: gz, status: 'pending_upload' });
    h.files.put(`docs/${gz}/partner/${partner.id}/${up.documentId}`, Buffer.alloc(10), 'application/pdf');
    await inC(h.post(`/api/documents/${up.documentId}/confirm`, partnerManager, {})).expect(201);
    const att = (await inC(h.post(`/api/partners/${partner.id}/documents`, partnerManager, { docType: 'mou', documentId: up.documentId })).expect(201)).body;
    expect(att).toMatchObject({ docType: 'mou', state: 'active', documentId: up.documentId });
    // a signed-sheet type is not a partner file, and a partner type is not a signed sheet
    const [sheetType] = await h.admin<{ id: string }>(`select id from document_types where area = 'distribution'`);
    await inC(h.post(`/api/partners/${partner.id}/documents/upload`, partnerManager, { documentTypeId: sheetType!.id, contentType: 'application/pdf', size: 10 })).expect(404);
  });

  it('a person\'s document still uploads and confirms as before, and cannot use the signed sheet type', async () => {
    const f = await household('HH-OLD-0001', 'Old Head');
    const [t] = await h.admin<{ id: string }>(`select id from document_types where name_en = 'Other Document'`);
    const up = (await inC(h.post(`/api/persons/${f.head}/documents`, manager, { documentTypeId: t!.id, contentType: 'application/pdf', size: 10 })).expect(201)).body;
    h.files.put(`docs/${gz}/${f.head}/${up.documentId}`, Buffer.alloc(10), 'application/pdf');
    await inC(h.post(`/api/documents/${up.documentId}/confirm`, manager, {})).expect(201);
    const [sheetType] = await h.admin<{ id: string }>(`select id from document_types where area = 'distribution'`);
    await inC(h.post(`/api/persons/${f.head}/documents`, manager, { documentTypeId: sheetType!.id, contentType: 'application/pdf', size: 10 })).expect(404);
  });

  it('a partner takes only its own files: household-owned and distribution-owned documents are refused', async () => {
    const partner = (await inC(h.post('/api/partners', partnerManager, { name: 'Owner Check', type: 'foundation' })).expect(201)).body;
    const d = await dist();
    const f = await household('HH-PO-0001', 'Po Head');
    const [mou] = await h.admin<{ id: string }>(`select id from document_types where name_en = 'MOU'`);
    const hhDoc = (await h.admin<{ id: string }>(
      `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, sha256, uploaded_at, status)
       values ($1,$2,$3,$4,'general',$5,10,'application/pdf',$6,now(),'uploaded') returning id`, [gz, f.hh, f.head, mou!.id, `k-${randomUUID()}`, 'a'.repeat(64)]))[0]!.id;
    const sheetDoc = await upload(d.id);
    for (const documentId of [hhDoc, sheetDoc]) {
      const res = await inC(h.post(`/api/partners/${partner.id}/documents`, partnerManager, { docType: 'mou', documentId })).expect(422);
      expect(res.body).toMatchObject({ error: 'partner_document_not_owned', params: {} });
    }
  });

  it('gives a link to a signed sheet under distributions, audits it, and 404s for another distribution\'s file', async () => {
    const d = await dist();
    const other = await dist();
    const doc = await upload(d.id);
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: doc })).expect(201);
    const res = await inC(h.get(`/api/distributions/${d.id}/signed-sheets/${doc}/url`, worker)).expect(200);
    expect(res.body.url).toBeTruthy();
    expect(res.body.expiresInSeconds).toBeGreaterThan(0);
    const rows = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'document_view' and context ->> 'distributionId' = $1`, [d.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.context).toMatchObject({ documentId: doc, distributionId: d.id });
    const miss = await inC(h.get(`/api/distributions/${other.id}/signed-sheets/${doc}/url`, worker)).expect(404);
    expect(miss.body).toMatchObject({ error: 'sheet_not_found' });
    await inC(h.get(`/api/distributions/${d.id}/signed-sheets/${doc}/url`, wbWorker), gz).expect(403);
    await inC(h.get(`/api/distributions/${d.id}/signed-sheets/${doc}/url`, wbWorker), wb).expect(404);
  });

  it('a request with no x-country-id header is refused with a clear 403, on the scan route too', async () => {
    const d = await dist();
    for (const res of [
      await h.post(`/api/distributions/${d.id}/scan`, worker, { token: 'tp1.x' }),
      await h.get(`/api/distributions/${d.id}/sheet`, worker),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'country_required', params: {} });
      expect(res.body.message).toContain('x-country-id');
    }
  });
});

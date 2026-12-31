import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPORT_REFRESH_QUEUE, REPORT_REFRESH_QUEUE_OPTIONS } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { createBoss } from '../../../../worker/src/boss';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string; stations: { id: string }[]; items: { id: string; kind: string }[]; funding: { id: string; partnerId: string | null }[] };
type Fam = { hh: string; head: string; ref: string };

describe('close with allocation, reopen, partner snapshot', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let manager: Session;
  let finance: Session;
  let managerId: string;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  const add = (d: string, ids: string[]) => idem(inC(h.post(`/api/distributions/${d}/recipients`, worker, { ids }))).expect(201);
  const recipientOf = async (d: string, hh: string, s: Session = worker) =>
    ((await inC(h.get(`/api/distributions/${d}/recipients`, s)).expect(200)).body.items as { id: string; householdId: string }[]).find((r) => r.householdId === hh)!;
  const body = (rid: string, by: string, o: object = {}) => ({
    id: randomUUID(), recipientId: rid, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: by, identityChecked: true, ...o,
  });
  const collect = async (d: string, f: Fam, status = 201, o: object = {}) => {
    const r = await recipientOf(d, f.hh);
    return inC(h.post(`/api/distributions/${d}/collections`, worker, body(r.id, f.head, o))).expect(status);
  };
  const close = (d: string, s: Session = worker, b: object = {}) => inC(h.post(`/api/distributions/${d}/close`, s, b));
  const reopen = (d: string, s: Session, b: object = { reason: 'A handover was missing a signature' }) => inC(h.post(`/api/distributions/${d}/reopen`, s, b));
  const allocations = (d: string, run?: number) => h.admin<{ household_id: string; funding_id: string; run_no: number; amount_minor: string; event_id: string }>(
    `select household_id, funding_id, run_no, amount_minor::text, event_id from distribution_allocations where distribution_id = $1 ${run ? `and run_no = ${run}` : ''} order by run_no, household_id`, [d]);

  async function household(name: string, eligible: boolean): Promise<Fam> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'2015-01-01','female') returning id`, [gz, hh!.id, name]);
    if (eligible) {
      const [a] = await h.admin<{ id: string }>(
        `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p!.id]);
      await h.admin(
        `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
         values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, p!.id, a!.id]);
    }
    return { hh: hh!.id, head: p!.id, ref: hh!.ref_code };
  }
  async function partner(name: string): Promise<string> {
    const [p] = await h.admin<{ id: string }>(`insert into partners (name, type, status) values ($1, 'charity', 'draft') returning id`, [name]);
    await h.admin(`insert into program_partners (program_id, partner_id) values ($1,$2)`, [programId, p!.id]);
    return p!.id;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const cm = await h.newUser([[gz, 'country_manager']]);
    managerId = cm.id;
    manager = await h.login(cm);
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('pays each family its own amount, and a partner for a number of families', async () => {
    const p = await partner('Two families');
    const d = await dist({ status: 'pending' });
    const f = [await household('F1', false), await household('F2', false), await household('F3', false)];
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: f.map((x) => x.hh), amounts: { [f[0]!.hh]: '200.00' } }))).expect(201);
    const put = (row: object) => inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [{ partnerId: p, fund: 'sadaqah', ...row }] }));
    await put({ families: 2, budget: { amount: '1.00', currency: 'USD' } }).expect(422);
    await put({}).expect(422);
    expect((await put({ families: 2 }).expect(200)).body[0]).toMatchObject({ partnerId: p, budget: null, familiesLimit: 2 });
    await inC(h.patch(`/api/distributions/${d.id}`, worker, { status: 'scheduled' })).expect(200);
    for (const x of f) await collect(d.id, x);
    const events = await h.admin<{ household_id: string; m: string }>(`select household_id, amount_minor::text as m from assistance_events where distribution_id = $1`, [d.id]);
    expect(Object.fromEntries(events.map((e) => [e.household_id, e.m]))).toEqual({ [f[0]!.hh]: '20000', [f[1]!.hh]: '10000', [f[2]!.hh]: '10000' });
    const s = (await inC(h.get(`/api/distributions/${d.id}/funding-summary`, worker)).expect(200)).body.funders;
    expect(s[0]).toMatchObject({ partnerId: p, familiesLimit: 2, families: 2, covered: { amount: '300.00' }, budget: null, unspent: null });
    expect(s[1]).toMatchObject({ partnerId: null, families: 1, covered: { amount: '100.00' } });
  });

  it('allocates in receive order to Partner A (zakat 250), Partner B (sadaqah 150), then Third Pillar; stores it; the snapshot reads it', async () => {
    const a = await partner('Partner A');
    const b = await partner('Partner B');
    const d = await dist();
    const funding = (await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [
      { partnerId: a, budget: { amount: '250.00', currency: 'USD' }, fund: 'zakat' },
      { partnerId: b, budget: { amount: '150.00', currency: 'USD' }, fund: 'sadaqah' },
    ] })).expect(200)).body as { id: string; partnerId: string | null }[];
    const fa = funding.find((f) => f.partnerId === a)!.id;
    const fb = funding.find((f) => f.partnerId === b)!.id;
    const ft = funding.find((f) => f.partnerId === null)!.id;
    const fams: Fam[] = [];
    for (let i = 1; i <= 6; i++) fams.push(await household(`H${i}`, i !== 2));
    await add(d.id, fams.map((f) => f.hh));
    for (const f of fams) await collect(d.id, f);
    for (const f of fams) expect((await h.admin(`select 1 from collection_events where household_id = $1`, [f.hh])).length).toBe(1);

    const preview = (await inC(h.get(`/api/distributions/${d.id}/funding-summary`, worker)).expect(200)).body;
    expect(preview).toMatchObject({ stored: false, runNo: 1 });

    const res = await close(d.id, worker, { reason: 'All stations finished' }).expect(200);
    expect(res.body).toMatchObject({ status: 'closed', allocationRun: 1, closedWithoutSheet: true });
    expect(res.body.closedAt).not.toBeNull();
    const rows = await allocations(d.id);
    const by = Object.fromEntries(fams.map((f, i) => [`h${i + 1}`, rows.find((r) => r.household_id === f.hh)!.funding_id]));
    expect(by).toEqual({ h1: fa, h2: fb, h3: fa, h4: ft, h5: ft, h6: ft });
    expect(rows.every((r) => r.run_no === 1 && r.amount_minor === '10000')).toBe(true);

    const sum = (await inC(h.get(`/api/distributions/${d.id}/funding-summary`, worker)).expect(200)).body;
    expect(sum.stored).toBe(true);
    expect(sum.funders.map((f: { fundingId: string; covered: { amount: string }; families: number; unspent: { amount: string } | null }) => [f.fundingId, f.covered.amount, f.families, f.unspent?.amount ?? null]))
      .toEqual([[fa, '200.00', 2, '50.00'], [fb, '100.00', 1, '50.00'], [ft, '300.00', 3, null]]);

    const snap = (await inC(h.get(`/api/partners/${a}/snapshot`, manager)).expect(200)).body;
    expect(snap).toMatchObject({ families: 2, people: 2, usdTotal: '20000' });
    expect(snap.distributions).toEqual([{ id: d.id, reference: expect.stringMatching(/^DST-/), date: today, families: 2, people: 2, usdTotal: '20000' }]);
    const snapB = (await inC(h.get(`/api/partners/${b}/snapshot`, manager)).expect(200)).body;
    expect(snapB).toMatchObject({ families: 1, usdTotal: '10000' });

    const audit = await h.admin<{ context: Record<string, unknown>; reason: string | null }>(`select context, reason from audit_log where action = 'distribution_closed' and context ->> 'distributionId' = $1`, [d.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ reason: 'All stations finished', context: { runNo: 1, families: 6, events: 6 } });
  });

  it('refuses to close while an event waits for an exchange rate, with the count and who to ask', async () => {
    const d = await dist({ currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }] });
    const f = await household('Rate', true);
    await add(d.id, [f.hh]);
    await collect(d.id, f);
    // the distribution says up front how many collections wait for a rate
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body.pendingRateCount).toBe(1);
    const res = await close(d.id).expect(409);
    expect(res.body).toMatchObject({ error: 'pending_rate_events', params: { count: 1 } });
    expect(res.body.message).toContain('Ask Finance');
    expect(await allocations(d.id)).toHaveLength(0);
    expect((await h.admin<{ status: string }>(`select status from distributions where id = $1`, [d.id]))[0]!.status).toBe('scheduled');
  });

  it('a close marks the dashboard snapshots dirty and queues one refresh in its transaction; a refused close does neither', async () => {
    const reset = async () => {
      await h.admin(`delete from pgboss.job where name = 'reporting.refresh'`);
      await h.admin(`update report_refresh_state set dirty_at = null`);
    };
    const seen = async () => ({
      dirty: (await h.admin<{ dirty_at: string | null }>(`select dirty_at from report_refresh_state`))[0]!.dirty_at !== null,
      jobs: (await h.admin<{ singleton_key: string }>(`select singleton_key from pgboss.job where name = 'reporting.refresh' and state = 'created'`)).map((r) => r.singleton_key),
    });
    // refused: a collection waits for a rate, the close rolls back
    const bad = await dist({ currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }] });
    const fb = await household('Rb', true);
    await add(bad.id, [fb.hh]);
    await collect(bad.id, fb);
    await reset();
    await close(bad.id).expect(409);
    expect(await seen()).toEqual({ dirty: false, jobs: [] });

    const d = await dist();
    const f = await household('Rd', true);
    await add(d.id, [f.hh]);
    await collect(d.id, f);
    await reset();
    await close(d.id).expect(200);
    expect(await seen()).toEqual({ dirty: true, jobs: ['all'] });
    // a repeat close changes nothing and queues nothing more
    await close(d.id).expect(200);
    expect((await seen()).jobs).toEqual(['all']);
  });

  it('a close still succeeds when the reporting.refresh queue does not exist: the snapshots are marked dirty and the cron covers the refresh', async () => {
    const owner = createBoss(h.db.url);
    await owner.start();
    try {
      await owner.deleteQueue(REPORT_REFRESH_QUEUE);
      const d = await dist();
      const f = await household('Rq', true);
      await add(d.id, [f.hh]);
      await collect(d.id, f);
      await h.admin(`update report_refresh_state set dirty_at = null`);
      const res = await close(d.id).expect(200); // no 500: the failed send is rolled back to its savepoint
      expect(res.body.status).toBe('closed');
      expect((await h.admin<{ dirty_at: string | null }>(`select dirty_at from report_refresh_state`))[0]!.dirty_at).not.toBeNull();
      expect((await h.admin<{ status: string }>(`select status from distributions where id = $1`, [d.id]))[0]!.status).toBe('closed');
      expect(await allocations(d.id)).toHaveLength(1); // the whole close committed
    } finally {
      await owner.createQueue(REPORT_REFRESH_QUEUE, { ...REPORT_REFRESH_QUEUE_OPTIONS });
      await owner.stop({ graceful: false });
    }
  });

  it('two closes at once store one allocation run and both answer closed', async () => {
    const d = await dist();
    const fams = [await household('C1', true), await household('C2', true)];
    await add(d.id, fams.map((f) => f.hh));
    for (const f of fams) await collect(d.id, f);
    const [x, y] = await Promise.all([close(d.id), close(d.id, manager)]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(x.body.status).toBe('closed');
    expect(y.body.status).toBe('closed');
    expect(await allocations(d.id)).toHaveLength(2);
    expect(await h.admin(`select 1 from audit_log where action = 'distribution_closed' and context ->> 'distributionId' = $1`, [d.id])).toHaveLength(1);
    // a later repeat is the stored result too
    expect((await close(d.id).expect(200)).body.closedAt).toBe(x.body.closedAt);
    expect(await allocations(d.id)).toHaveLength(2);
  });

  it('leaves out duplicate exceptions and held-trust events', async () => {
    const d = await dist();
    const f = await household('Dup', true);
    await add(d.id, [f.hh]);
    await collect(d.id, f);
    const r = await recipientOf(d.id, f.hh);
    await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, manager, { ...body(r.id, f.head), reason: 'the first handover was not signed' })).expect(201);
    await close(d.id).expect(200);
    const rows = await allocations(d.id);
    expect(rows).toHaveLength(1);
    const ev = await h.admin<{ flag_duplicate: boolean }>(`select flag_duplicate from assistance_events where id = $1`, [rows[0]!.event_id]);
    expect(ev[0]!.flag_duplicate).toBe(false);

    const t = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [managerId] });
    const g = await household('Held', true);
    await h.admin(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, wording_version, consent_method, staff_user_id, valid_from)
      values ($1,$2,$2,false,'{orphan}','v1','signature',gen_random_uuid(),'2020-01-01')`, [gz, g.head]);
    await idem(inC(h.post('/api/ledger/receipts', finance, { personId: g.head, money: { amount: '150.00', currency: 'USD' }, donorRef: 'D-1', receivedOn: '2026-11-01', scope: 'orphan' }))).expect(201);
    await add(t.id, [g.hh]);
    const tr = await recipientOf(t.id, g.hh);
    await inC(h.post(`/api/distributions/${t.id}/collections`, manager, body(tr.id, g.head))).expect(201);
    await close(t.id, manager).expect(200);
    expect(await allocations(t.id)).toHaveLength(0);
  });

  it('closes without a signed sheet and flags it; with an active sheet it does not; a collection after close is refused', async () => {
    const d = await dist();
    const f = await household('Late', true);
    await add(d.id, [f.hh]);
    const sheet = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets/upload`, worker, { contentType: 'application/pdf', size: 10 })).expect(201)).body as { documentId: string };
    h.files.put(`docs/${gz}/distribution/${d.id}/${sheet.documentId}`, Buffer.alloc(10), 'application/pdf');
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: sheet.documentId })).expect(201);
    const res = await close(d.id).expect(200);
    expect(res.body.closedWithoutSheet).toBe(false);
    const late = await collect(d.id, f, 409);
    expect(late.body).toMatchObject({ error: 'distribution_closed', params: { needsPermission: 'approve_overrides' } });
  });

  describe('files that have not reached the server', () => {
    const declared = { kind: 'signature', sha256: 'c'.repeat(64), size: 321 };
    const withFile = async () => {
      const d = await dist();
      const f = await household('Files', true);
      await add(d.id, [f.hh]);
      const coll = (await collect(d.id, f, 201, { files: [declared] })).body.collection.id as string;
      return { d, f, coll };
    };

    it('a close with one missing file is refused with its count, and a Country Manager closes anyway with a reason; the missing file is listed', async () => {
      const { d, coll } = await withFile();
      const refused = await close(d.id).expect(409);
      expect(refused.body).toMatchObject({ error: 'files_pending', params: { count: 1 } });
      expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body).toMatchObject({ status: 'scheduled', filesPendingCount: 1 });
      // a Country Manager must say why
      expect((await close(d.id, manager, { closeWithMissingFiles: true }).expect(422)).body.error).toBe('close_files_reason_required');
      const ok = await close(d.id, manager, { closeWithMissingFiles: true, reason: 'The phone was lost' }).expect(200);
      expect(ok.body).toMatchObject({ status: 'closed', filesMissing: [{ collectionId: coll, kind: 'signature' }], filesPendingCount: 1 });
      const audit = await h.admin<{ reason: string; context: { filesMissing: number } }>(`select reason, context from audit_log where action = 'distribution_closed' and context ->> 'distributionId' = $1`, [d.id]);
      expect(audit[0]).toMatchObject({ reason: 'The phone was lost', context: { filesMissing: 1 } });
      // a reopen clears the list
      const re = await reopen(d.id, manager).expect(200);
      expect(re.body.filesMissing).toEqual([]);
    });

    it('a Case Worker cannot pass closeWithMissingFiles, and is told who can', async () => {
      const { d } = await withFile();
      const res = await close(d.id, worker, { closeWithMissingFiles: true, reason: 'No time' }).expect(403);
      expect(res.body).toMatchObject({ error: 'close_files_needs_lead', params: { needsPermission: 'approve_overrides' } });
      expect((await h.admin<{ status: string }>(`select status from distributions where id = $1`, [d.id]))[0]!.status).toBe('scheduled');
    });

    it('closes normally once the file is uploaded, and a reversed handover no longer holds the close', async () => {
      const { d, coll } = await withFile();
      await h.admin(`select app.complete_collection_file($1::uuid, 'signature', $2, $3)`, [coll, declared.sha256, declared.size]).catch(async () => {
        // the definer needs a session user: mark it the way the owner role would
        await h.admin(`update collection_files set uploaded_at = now() where collection_id = $1`, [coll]);
      });
      const ok = await close(d.id).expect(200);
      expect(ok.body).toMatchObject({ status: 'closed', filesMissing: [], filesPendingCount: 0 });
      const d2 = await withFile();
      await h.admin(`update collection_events set reversed = true where id = $1`, [d2.coll]);
      await close(d2.d.id).expect(200);
    });
  });

  it('refuses to close a pending distribution and to reopen one that is not closed, saying what to do', async () => {
    const d = await dist({ status: 'pending' });
    const res = await close(d.id).expect(409);
    expect(res.body.error).toBe('not_scheduled');
    const o = await dist();
    const nc = await reopen(o.id, manager).expect(409);
    expect(nc.body).toMatchObject({ error: 'not_closed' });
  });

  it('reopen: a Case Worker is told which permission is needed; a Country Manager bumps the run, and the next close stores run 2 beside run 1', async () => {
    const d = await dist();
    const f = await household('Re', true);
    await add(d.id, [f.hh]);
    await collect(d.id, f);
    await close(d.id).expect(200);

    const denied = await reopen(d.id, worker).expect(403);
    expect(denied.body).toMatchObject({ error: 'reopen_needs_lead', params: { needsPermission: 'approve_overrides' } });
    expect(denied.body.message).not.toContain('approve_overrides');
    await reopen(d.id, manager, { reason: 'short' }).expect(422);

    const ok = await reopen(d.id, manager).expect(200);
    expect(ok.body).toMatchObject({ status: 'scheduled', allocationRun: 2, closedAt: null });
    const audit = await h.admin<{ reason: string; context: Record<string, unknown> }>(`select reason, context from audit_log where action = 'distribution_reopened' and context ->> 'distributionId' = $1`, [d.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ reason: 'A handover was missing a signature', context: { fromRun: 1, toRun: 2 } });
    // the stale run never counts for a partner while the distribution is open
    expect((await inC(h.get(`/api/distributions/${d.id}/funding-summary`, worker)).expect(200)).body).toMatchObject({ stored: false, runNo: 2 });

    await close(d.id).expect(200);
    const rows = await allocations(d.id);
    expect(rows.map((r) => r.run_no)).toEqual([1, 2]);
    expect(rows[0]!.event_id).toBe(rows[1]!.event_id);
  });

  const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

  it('refuses a reversal on a closed distribution, at request and at approval; after reopen it works and the re-close stores a consistent run 2', async () => {
    const a = await partner('Rev partner');
    const d = await dist();
    await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [{ partnerId: a, budget: { amount: '500.00', currency: 'USD' }, fund: 'sadaqah' }] })).expect(200);
    const f1 = await household('R1', true);
    const f2 = await household('R2', true);
    await add(d.id, [f1.hh, f2.hh]);
    const c1 = (await collect(d.id, f1)).body.events[0].id as string;
    const c2 = (await collect(d.id, f2)).body.events[0].id as string;
    // a request opened before the close, approved after it
    const early = await idem(inC(h.post('/api/reversals', worker, { target: 'event', targetId: c2, reason: 'recorded for the wrong family' }))).expect(201);
    await close(d.id).expect(200);

    const refused = await idem(inC(h.post('/api/reversals', worker, { target: 'event', targetId: c1, reason: 'recorded for the wrong family' }))).expect(409);
    expect(refused.body).toMatchObject({ error: 'distribution_closed', params: { needsPermission: 'approve_overrides' } });
    expect(refused.body.message).toContain('Ask a Country Manager to reopen');
    const lateApproval = await idem(inC(h.post(`/api/reversals/${early.body.id}/decision`, manager, { decision: 'approve' }))).expect(409);
    expect(lateApproval.body.error).toBe('distribution_closed');
    expect((await h.admin<{ status: string }>(`select status from assistance_events where id = $1`, [c2]))[0]!.status).toBe('recorded');
    expect((await h.admin(`select 1 from distribution_allocations where distribution_id = $1`, [d.id]))).toHaveLength(2);

    await reopen(d.id, manager).expect(200);
    await idem(inC(h.post(`/api/reversals/${early.body.id}/decision`, manager, { decision: 'approve' }))).expect(201);
    await close(d.id).expect(200);
    const run2 = await allocations(d.id, 2);
    expect(run2).toHaveLength(1);
    expect(run2[0]!.household_id).toBe(f1.hh);
    const sum = (await inC(h.get(`/api/distributions/${d.id}/funding-summary`, worker)).expect(200)).body;
    expect(sum.funders[0]).toMatchObject({ covered: { amount: '100.00' }, families: 1, unspent: { amount: '400.00' } });
    const snap = (await inC(h.get(`/api/partners/${a}/snapshot`, manager)).expect(200)).body;
    expect(snap).toMatchObject({ families: 1, usdTotal: '10000' });
  });

  it('reopen with the late window already past needs a new last date; a bad date is refused; a good one is saved and collections work again', async () => {
    const d = await dist();
    const f = await household('Win', true);
    await add(d.id, [f.hh]);
    await h.admin(`update distributions set date = $2 where id = $1`, [d.id, shift(today, -3)]);
    await close(d.id).expect(200); // no collections: the zero-event close
    expect(await allocations(d.id)).toHaveLength(0);

    const need = await reopen(d.id, manager).expect(409);
    expect(need.body).toMatchObject({ error: 'reopen_needs_new_date', params: { until: shift(today, -3) } });
    expect((await h.admin<{ status: string; allocation_run: number }>(`select status, allocation_run from distributions where id = $1`, [d.id]))[0]).toEqual({ status: 'closed', allocation_run: 1 });
    const bad = await reopen(d.id, manager, { reason: 'A handover was missing a signature', lateUntil: shift(today, -1) }).expect(422);
    expect(bad.body).toMatchObject({ error: 'reopen_date_invalid', params: { minDate: today } });

    const ok = await reopen(d.id, manager, { reason: 'A handover was missing a signature', lateUntil: shift(today, 2) }).expect(200);
    expect(ok.body).toMatchObject({ status: 'scheduled', lateUntil: shift(today, 2), allocationRun: 2 });
    const col = await collect(d.id, f);
    expect(col.body.collection.late).toBe(true);
    const audit = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'distribution_reopened' and context ->> 'distributionId' = $1`, [d.id]);
    expect(audit[0]!.context).toMatchObject({ oldLateUntil: null, newLateUntil: shift(today, 2) });
  });

  it('refuses a Case Worker of another country on every route with a clear body', async () => {
    const wb = h.country('WB');
    const other = await h.login(await h.newUser([[wb, 'case_worker']]));
    const d = await dist();
    for (const [m, path] of [['post', 'close'], ['post', 'reopen'], ['get', 'funding-summary']] as const) {
      const res = await inC(m === 'post' ? h.post(`/api/distributions/${d.id}/${path}`, other, { reason: 'long enough reason' }) : h.get(`/api/distributions/${d.id}/${path}`, other)).expect(403);
      expect(res.body.error).toBe('country_not_allowed');
    }
    await close(randomUUID()).expect(404);
  });
});

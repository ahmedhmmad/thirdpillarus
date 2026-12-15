import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string; stations: { id: string }[]; funding: { id: string; partnerId: string | null }[] };
type Fam = { hh: string; head: string };
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Phase 3b end to end through the real API and database: location, partners, distribution, tokens, scans, override, denial, sheet, decision, close. */
describe('Phase 3b distributions journey', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let manager: Session;
  let manager2: Session;
  let admin: Session;
  let programId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  async function household(name: string, eligible: boolean, children = 0): Promise<Fam> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1990-01-01','female') returning id`, [gz, hh!.id, name]);
    for (let i = 0; i < children; i++) {
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'child',$3,'2015-01-01','male')`, [gz, hh!.id, `${name} child ${i + 1}`]);
    }
    if (eligible) {
      const [a] = await h.admin<{ id: string }>(
        `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p!.id]);
      await h.admin(
        `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
         values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, p!.id, a!.id]);
    }
    return { hh: hh!.id, head: p!.id };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    manager2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ($1,'ILS','0.25','manual','confirmed')`, [today]);
  });
  afterAll(() => h?.stop());

  it('runs from location and partners to a closed, allocated, reviewed distribution', async () => {
    // 1. A Country Manager saves a location and two partners linked to the program
    const location = (await inC(h.post('/api/locations', manager, { name: 'Journey Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id as string;
    const partnerIds: string[] = [];
    for (const name of ['Partner A', 'Partner B']) {
      const res = await inC(h.post('/api/partners', manager, { name, type: 'foundation', status: 'active', country: 'Jordan', address: 'Amman', contactName: 'Sam', contactEmail: 'sam@example.org', contactPhone: '+962 1' })).expect(201);
      partnerIds.push(res.body.id);
    }
    const [pa, pb] = partnerIds as [string, string];
    await inC(h.put(`/api/programs/${programId}/partners`, admin, { partnerIds })).expect(200);
    expect(await h.admin(`select 1 from program_partners where program_id = $1 and partner_id in ($2,$3)`, [programId, pa, pb])).toHaveLength(2);

    // 2. A Case Worker creates the distribution with funders: A zakat 250, B sadaqah 150 ILS
    const d = (await idem(inC(h.post('/api/distributions', worker, {
      programId, title: 'Zakat and Sadaqah', status: 'scheduled', date: today, locationId: location, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
      currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
    }))).expect(201)).body as Dist;
    const funding = (await inC(h.put(`/api/distributions/${d.id}/funding`, worker, { rows: [
      { partnerId: pa, budget: { amount: '250.00', currency: 'ILS' }, fund: 'zakat' },
      { partnerId: pb, budget: { amount: '150.00', currency: 'ILS' }, fund: 'sadaqah' },
    ] })).expect(200)).body as { id: string; partnerId: string | null }[];
    const fa = funding.find((f) => f.partnerId === pa)!.id;
    const fb = funding.find((f) => f.partnerId === pb)!.id;
    const ft = funding.find((f) => f.partnerId === null)!.id;

    // 6 households: the second is not eligible; the third and fifth have children
    const fams = [await household('H1', true), await household('H2', false), await household('H3', true, 2), await household('H4', true), await household('H5', true, 1), await household('H6', true)];
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: fams.map((f) => f.hh) }))).expect(201);
    const rec = async (hh: string) => ((await inC(h.get(`/api/distributions/${d.id}/recipients`, worker)).expect(200)).body.items as { id: string; householdId: string }[]).find((r) => r.householdId === hh)!;

    // 3. Bulk-issue tokens (plaintext only in this response)
    const issued = (await idem(inC(h.post(`/api/distributions/${d.id}/tokens`, worker, {}))).expect(201)).body as { items: { householdId: string; token: string }[] };
    expect(issued.items).toHaveLength(6);
    const tokenOf = (hh: string) => issued.items.find((i) => i.householdId === hh)!.token;
    for (const i of issued.items) expect(i.token).toMatch(/^tp1\.[A-Za-z0-9_-]{43}$/);

    // 4. Scan and collect five households in order
    const events = new Map<string, string>();
    for (let i = 0; i < 5; i++) {
      const f = fams[i]!;
      const scan = (await inC(h.post(`/api/distributions/${d.id}/scan`, worker, { token: tokenOf(f.hh), stationId: d.stations[0]!.id })).expect(200)).body;
      expect(scan.result).toBe('on_list');
      expect(scan.recipient.fund).toBe(i === 1 ? 'sadaqah' : 'zakat');
      const cid = randomUUID();
      const res = await inC(h.post(`/api/distributions/${d.id}/collections`, worker, {
        id: cid, recipientId: scan.recipient.id, method: 'scan', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
      })).expect(201);
      events.set(f.hh, cid);
      expect(res.body.events[0].fund).toBe(i === 1 ? 'sadaqah' : 'zakat'); // the ineligible household's event is sadaqah
      expect(res.body.events[0].usdAmount).toBe('25.00');
    }
    const ineligible = await h.admin<{ fund: string }>(`select fund from assistance_events where household_id = $1`, [fams[1]!.hh]);
    expect(ineligible.map((e) => e.fund)).toEqual(['sadaqah']);

    // 5. A Country Manager's duplicate override on the third household sets collected_twice
    const dupId = randomUUID();
    const r3 = await rec(fams[2]!.hh);
    await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, manager, {
      id: dupId, recipientId: r3.id, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: fams[2]!.head, identityChecked: true, reason: 'the first handover was not signed',
    })).expect(201);
    expect((await h.admin<{ collected_twice: boolean }>(`select collected_twice from households where id = $1`, [fams[2]!.hh]))[0]!.collected_twice).toBe(true);

    // 6. The sixth household is denied, with a reason
    const r6 = await rec(fams[5]!.hh);
    await inC(h.post(`/api/distributions/${d.id}/marks`, worker, { recipientId: r6.id, status: 'denied', reason: 'photo_mismatch' })).expect(201);

    // 7. A signed sheet is attached
    const sheet = (await inC(h.post(`/api/distributions/${d.id}/signed-sheets/upload`, worker, { contentType: 'application/pdf', size: 10 })).expect(201)).body as { documentId: string };
    h.files.put(`docs/${gz}/distribution/${d.id}/${sheet.documentId}`, Buffer.alloc(10), 'application/pdf');
    await inC(h.post(`/api/distributions/${d.id}/signed-sheets`, worker, { documentId: sheet.documentId })).expect(201);

    // 8. A different Country Manager decides the double collection: move to sadaqah, staff error
    const decision = (await idem(inC(h.post(`/api/distribution-review/duplicates/${dupId}/decision`, manager2, { outcome: 'move_to_sadaqah', reason: 'staff_error' }))).expect(201)).body;
    expect(decision).toMatchObject({ outcome: 'move_to_sadaqah', reason: 'staff_error' });
    expect(decision.sadaqahEventIds).toHaveLength(1);
    // the aid of the duplicate is counted once, as sadaqah
    const standing = await h.admin<{ fund: string; source: string }>(
      `select fund, source from assistance_events where household_id = $1 and reverses_event_id is null and status = 'recorded' and (collection_id = $2 or id = $3)`,
      [fams[2]!.hh, dupId, decision.sadaqahEventIds[0]]);
    expect(standing.map((e) => e.fund)).toEqual(['sadaqah']);

    // 9. Close; closing twice stores one run
    const c1 = await inC(h.post(`/api/distributions/${d.id}/close`, worker, { reason: 'All stations finished' })).expect(200);
    expect(c1.body).toMatchObject({ status: 'closed', allocationRun: 1, closedWithoutSheet: false });
    const c2 = await inC(h.post(`/api/distributions/${d.id}/close`, worker, { reason: 'All stations finished' })).expect(200);
    expect(c2.body.closedAt).toBe(c1.body.closedAt);
    const rows = await h.admin<{ household_id: string; funding_id: string; run_no: number; amount_minor: string }>(
      `select household_id, funding_id, run_no, amount_minor::text from distribution_allocations where distribution_id = $1 order by household_id`, [d.id]);
    expect(rows.every((r) => r.run_no === 1)).toBe(true);
    expect(rows).toHaveLength(5);
    const by = Object.fromEntries(fams.map((f, i) => [`h${i + 1}`, rows.find((r) => r.household_id === f.hh)?.funding_id ?? null]));
    // Task 9 table: zakat budget covers all-zakat groups in receive order; sadaqah budget covers any; the rest is Third Pillar
    expect(by).toEqual({ h1: fa, h2: fb, h3: fa, h4: ft, h5: ft, h6: null });
    expect(await h.admin(`select 1 from audit_log where action = 'distribution_closed' and context ->> 'distributionId' = $1`, [d.id])).toHaveLength(1);

    // 10. Household totals in USD come from the stored rate (0.25 USD per ILS)
    const totals = await h.admin<{ household_id: string; usd: string }>(
      `select household_id, sum(usd_amount_minor)::text as usd from assistance_events where household_id = any($1::uuid[]) and reverses_event_id is null and status = 'recorded' group by household_id`, [fams.map((f) => f.hh)]);
    const usd = Object.fromEntries(fams.map((f, i) => [`h${i + 1}`, totals.find((t) => t.household_id === f.hh)?.usd ?? null]));
    expect(usd).toEqual({ h1: '2500', h2: '2500', h3: '5000', h4: '2500', h5: '2500', h6: null });
    expect(await h.admin(`select 1 from assistance_events where distribution_id = $1 and (rate_id is null or usd_per_unit is distinct from 0.25)`, [d.id])).toHaveLength(0);

    // 11. Audit: one row per write on the money and handover tables
    for (const [t, col] of [["collection_events", "distribution_id"], ["assistance_events", "distribution_id"], ["distribution_allocations", "distribution_id"], ["signed_sheets", "distribution_id"], ["digital_ids", "distribution_id"], ["distribution_recipients", "distribution_id"], ["duplicate_decisions", "collection_id"]] as const) {
      const n = (await h.admin<{ n: string }>(`select count(*)::text as n from ${t} where ${col === "collection_id" ? "collection_id in (select id from collection_events where distribution_id = $1)" : col + " = $1"}`, [d.id]))[0]!.n;
      expect(Number(n), `${t} has rows`).toBeGreaterThan(0);
      const a = await h.admin<{ n: string }>(`select count(*)::text as n from audit_log where table_name = $1 and kind = $2 and action = $3 and row_id in (select id::text from ${t} where ${col === "collection_id" ? "collection_id in (select id from collection_events where distribution_id = $4)" : col + " = $4"})`, [t, "row", "INSERT", d.id]);
      expect(a[0]!.n, `${t} audit rows`).toBe(n);
    }

    // 12. No plaintext token in any table or in the audit log
    const raws = issued.items.map((i) => i.token.slice(4));
    for (const raw of raws) {
      const tables = (await h.admin<{ table_name: string }>(`select distinct table_name from information_schema.columns where table_schema = $1 and data_type in ($2,$3,$4,$5) and table_name in (select table_name from information_schema.tables where table_schema = $1 and table_type = $6)`, ["public", "text", "jsonb", "json", "character varying", "BASE TABLE"])).map((r) => r.table_name);
      expect(tables.length).toBeGreaterThan(30);
      for (const t of tables) {
        expect(await h.admin(`select 1 from ${t} x where x::text like $1`, [`%${raw}%`]), `${t} holds no plaintext`).toHaveLength(0);
      }
    }
    const hashes = await h.admin<{ token_hash: string }>(`select encode(token_hash, 'hex') as token_hash from digital_ids where distribution_id = $1`, [d.id]);
    expect(new Set(hashes.map((x) => x.token_hash))).toEqual(new Set(issued.items.map((i) => sha(i.token))));
  });
});

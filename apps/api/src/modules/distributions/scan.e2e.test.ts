import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string; stations: { id: string }[] };
type Fam = { hh: string; head: string; ref: string };

describe('scan resolution', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let manager: Session;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c = gz) => r.set('x-country-id', c);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  const add = (d: string, ids: string[]) => idem(inC(h.post(`/api/distributions/${d}/recipients`, worker, { ids }))).expect(201);
  const rows = async (d: string) => (await inC(h.get(`/api/distributions/${d}/recipients`, worker)).expect(200)).body.items as { id: string; householdId: string }[];
  const issue = async (d: string): Promise<Record<string, string>> => {
    const items = (await idem(inC(h.post(`/api/distributions/${d}/tokens`, worker, {}))).expect(201)).body.items as { householdId: string; token: string }[];
    return Object.fromEntries(items.map((i) => [i.householdId, i.token]));
  };
  const family = async (hh: string) => (await inC(h.post(`/api/households/${hh}/family-token`, worker, {})).expect(201)).body.token as string;
  const scan = (d: string, token: string, o: object = {}, s: Session = worker, c = gz) => inC(h.post(`/api/distributions/${d}/scan`, s, { token, ...o }), c);
  const logRows = (d: string) => h.admin<{ result: string; household_id: string | null; token_hash: Buffer | null }>(`select result, household_id, token_hash from scan_log where distribution_id = $1 order by created_at`, [d]);

  async function household(name: string, eligible: boolean): Promise<Fam> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, id_last4, details) values ($1,$2,'head',$3,'1234','{"medical":"secret"}'::jsonb) returning id`, [gz, hh!.id, name]);
    if (eligible) {
      const [a] = await h.admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p!.id]);
      await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
        values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, p!.id, a!.id]);
    }
    return { hh: hh!.id, head: p!.id, ref: hh!.ref_code };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('a listed household at its station is on_list with the fund and items; no log row; no sensitive keys', async () => {
    const d = await dist();
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const tok = (await issue(d.id))[f.hh]!;
    const res = await scan(d.id, tok, { stationId: d.stations[0]!.id }).expect(200);
    expect(res.body).toMatchObject({ result: 'on_list', recipient: { householdRef: f.ref, displayName: 'Amal', size: 1, fund: 'zakat', status: 'waiting', items: [{ kind: 'cash', amount: '100.00' }] } });
    expect(res.body.recipient.mayReceive).toEqual([{ name: 'Amal', note: 'head_of_household' }]);
    expect(res.body.recipient.collector).toEqual({ id: f.head, name: 'Amal' });
    const tokenHash = createHash('sha256').update(tok, 'utf8').digest('hex');
    const resolve = (body: object) => inC(h.post('/api/distributions/' + d.id + '/scan', worker, body));
    const hashed = await resolve({ tokenHash, stationId: d.stations[0]!.id }).expect(200);
    expect(hashed.body).toEqual(res.body);
    await resolve({ tokenHash: 'A'.repeat(64) }).expect(422);
    await resolve({ tokenHash: 'abc' }).expect(422);
    await resolve({ tokenHash, token: tok }).expect(422);
    expect(await logRows(d.id)).toHaveLength(0);
    const text = JSON.stringify(res.body);
    for (const k of ['idNumber', 'idLast4', 'phone', 'medical', 'secret']) expect(text).not.toContain(k);
  });

  it('a family card resolves the same, and a URL-shaped scan resolves like the raw token', async () => {
    const d = await dist();
    const f = await household('Huda', false);
    await add(d.id, [f.hh]);
    const tok = await family(f.hh);
    const raw = await scan(d.id, tok).expect(200);
    const url = await scan(d.id, `https://x.example/id/${tok}`).expect(200);
    expect(raw.body.result).toBe('on_list');
    expect(url.body).toEqual(raw.body);
    expect(raw.body.recipient.fund).toBe('sadaqah');
  });

  it('the same token at another station is on_list_other_station, and it is logged', async () => {
    const d = await dist();
    const st = (await idem(inC(h.post(`/api/distributions/${d.id}/stations`, worker, { name: 'Gate 2' }))).expect(201)).body;
    const f = await household('Nour', true);
    await add(d.id, [f.hh]);
    const tok = (await issue(d.id))[f.hh]!;
    const res = await scan(d.id, tok, { stationId: st.id }).expect(200);
    expect(res.body.result).toBe('on_list_other_station');
    expect(res.body.recipient.stationName).toBeTruthy();
    expect((await logRows(d.id)).map((r) => r.result)).toEqual(['on_list_other_station']);
  });

  it('a household not on the list is not_on_list with its ref and name, and a log row', async () => {
    const d = await dist();
    const f = await household('Salma', true);
    const tok = await family(f.hh);
    const res = await scan(d.id, tok).expect(200);
    expect(res.body).toMatchObject({ result: 'not_on_list', recipient: { id: f.hh, householdRef: f.ref, displayName: 'Salma' } });
    const log = await logRows(d.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ result: 'not_on_list', household_id: f.hh });
  });

  it('after a collection the same token is already_collected with previous', async () => {
    const d = await dist();
    const f = await household('Rima', true);
    await add(d.id, [f.hh]);
    const tok = (await issue(d.id))[f.hh]!;
    const r = (await rows(d.id))[0]!;
    await inC(h.post(`/api/distributions/${d.id}/collections`, worker, {
      id: randomUUID(), recipientId: r.id, method: 'scan', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
    })).expect(201);
    const res = await scan(d.id, tok).expect(200);
    expect(res.body.result).toBe('already_collected');
    expect(res.body.previous).toMatchObject({ stationName: expect.any(String), staffName: expect.any(String) });
    expect(Date.parse(res.body.previous.at)).not.toBeNaN();
  });

  it('a revoked family card is revoked and reveals nothing about its holder', async () => {
    const d = await dist();
    const f = await household('Layla', true);
    await add(d.id, [f.hh]);
    const tok = await family(f.hh);
    await inC(h.post(`/api/households/${f.hh}/family-token/revoke`, worker, { reason: 'Lost ID' })).expect(200);
    const res = await scan(d.id, tok).expect(200);
    expect(res.body).toEqual({ result: 'revoked' });
    expect(JSON.stringify(res.body)).not.toContain('Layla');
    expect((await logRows(d.id)).map((r) => r.result)).toEqual(['revoked']);
  });

  it('a distribution token of another distribution, or of a closed one, is not_valid_for_distribution without data', async () => {
    const a = await dist();
    const b = await dist();
    const f = await household('Dina', true);
    await add(a.id, [f.hh]);
    await add(b.id, [f.hh]);
    const tokB = (await issue(b.id))[f.hh]!;
    const wrong = await scan(a.id, tokB).expect(200);
    expect(wrong.body).toEqual({ result: 'not_valid_for_distribution' });
    await h.admin(`update distributions set status = 'closed' where id = $1`, [b.id]);
    const closed = await scan(b.id, tokB).expect(200);
    expect(closed.body).toEqual({ result: 'not_valid_for_distribution' });
  });

  it('a random string is unknown_token with the shape of a miss, naming nobody', async () => {
    const d = await dist();
    const res = await scan(d.id, 'tp1.' + randomUUID().replace(/-/g, '')).expect(200);
    expect(res.body).toEqual({ result: 'unknown_token' });
    const log = await logRows(d.id);
    expect(log[0]).toMatchObject({ result: 'unknown_token', household_id: null });
    expect(log[0]!.token_hash).not.toBeNull();
  });

  it('a token of another country is unknown_token', async () => {
    const d = await dist();
    const [hh] = await h.admin<{ id: string }>(`select id from countries where code <> 'GZ' limit 1`);
    const [other] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [hh!.id, `HH-${randomUUID().slice(0, 8)}`]);
    const tok = 'tp1.' + randomUUID().replace(/-/g, '') + 'x';
    const { createHash } = await import('node:crypto');
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family',decode($3,'hex'),(select id from users limit 1))`,
      [hh!.id, other!.id, createHash('sha256').update(tok).digest('hex')]);
    const res = await scan(d.id, tok).expect(200);
    expect(res.body).toEqual({ result: 'unknown_token' });
  });

  it('Zakat only with an ineligible household is not_eligible_for_fund', async () => {
    const z = await dist({ fundRule: 'zakat_only' });
    const f = await household('Omar', true);
    await add(z.id, [f.hh]);
    const tok = (await issue(z.id))[f.hh]!;
    await h.admin(`update zakat_eligibility_determinations set valid_to = now() - interval '1 day' where person_id = $1`, [f.head]);
    const res = await scan(z.id, tok).expect(200);
    expect(res.body.result).toBe('not_eligible_for_fund');
    expect(res.body.recipient.fund).toBeNull();
  });

  it('a person distribution shows the guardian as who may receive', async () => {
    const d = await dist({ unit: 'person' });
    const f = await household('Guardian', true);
    const [child] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'child','Kid','2015-01-01') returning id`, [gz, f.hh]);
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [child!.id] }))).expect(201);
    const tok = (await issue(d.id))[f.hh]!;
    const res = await scan(d.id, tok).expect(200);
    expect(res.body.recipient.displayName).toBe('Kid');
    expect(res.body.recipient.mayReceive.map((m: { note: string }) => m.note)).toContain('guardian');
  });

  it('a denial of someone not on the list is stored with the reason and household, never the token, and is audited', async () => {
    const d = await dist();
    const f = await household('Rania', true);
    const tok = await family(f.hh);
    const made = await inC(h.post(`/api/distributions/${d.id}/scan-denials`, worker, { tokenHash: createHash('sha256').update(tok).digest('hex'), reason: 'outside_area', note: 'Lives in Khan Younis' })).expect(201);
    const [row] = await h.admin<{ result: string; household_id: string; reason: string; token_hash: Buffer; staff_user_id: string }>(`select result, household_id, reason, token_hash, staff_user_id from scan_log where distribution_id = $1 and result = 'denied'`, [d.id]);
    expect(row).toMatchObject({ result: 'denied', household_id: f.hh, reason: 'outside_area: Lives in Khan Younis' });
    expect(JSON.stringify(row)).not.toContain(tok.slice(4));
    expect(await h.admin(`select 1 from audit_log where table_name = 'scan_log' and row_id = $1 and action = 'INSERT'`, [made.body.id])).toHaveLength(1);
    await inC(h.post(`/api/distributions/${d.id}/scan-denials`, worker, { token: 'tp1.unknown', reason: 'other' })).expect(201);
    expect((await logRows(d.id)).filter((r) => r.result === 'denied').map((r) => r.household_id)).toEqual([f.hh, null]);
    await inC(h.post(`/api/distributions/${d.id}/scan-denials`, worker, { token: tok, reason: 'nope' })).expect(422);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await inC(h.post(`/api/distributions/${d.id}/scan-denials`, viewer, { token: tok, reason: 'other' })).expect(403);
  });

  it('a denial is refused on a pending, closed or cancelled distribution and for a station of another distribution', async () => {
    const d = await dist();
    const other = await dist();
    const post = (id: string, o: object) => inC(h.post(`/api/distributions/${id}/scan-denials`, worker, { token: 'tp1.x', reason: 'other', ...o }));
    await post(d.id, { stationId: other.stations[0]!.id }).expect(422).expect((r) => expect(r.body.error).toBe('station_not_found'));
    await post(d.id, { stationId: d.stations[0]!.id }).expect(201);
    const pending = await dist({ status: 'pending' });
    await post(pending.id, {}).expect(409).expect((r) => expect(r.body.error).toBe('not_scheduled'));
    await h.admin(`update distributions set status = 'cancelled' where id = $1`, [other.id]);
    await post(other.id, {}).expect(409).expect((r) => expect(r.body.error).toBe('distribution_cancelled'));
    await h.admin(`update distributions set status = 'closed' where id = $1`, [d.id]);
    await post(d.id, {}).expect(409).expect((r) => expect(r.body.error).toBe('distribution_closed'));
    expect((await logRows(pending.id)).filter((r) => r.result === 'denied')).toHaveLength(0);
  });

  it('the token never reaches the logger', async () => {
    const d = await dist();
    const f = await household('Quiet', true);
    await add(d.id, [f.hh]);
    const tok = (await issue(d.id))[f.hh]!;
    const raw = tok.slice(4);
    const seen: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => vi.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => { seen.push(JSON.stringify(a)); }));
    const cons = (['log', 'warn', 'error', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { seen.push(JSON.stringify(a)); }));
    try {
      await scan(d.id, tok).expect(200);
      await scan(d.id, 'tp1.bad' + raw).expect(200);
    } finally {
      [...spies, ...cons].forEach((s) => s.mockRestore());
    }
    expect(seen.join('\n')).not.toContain(raw);
  });

  it('a Case Worker of another country gets 403; a user without the permission gets 403', async () => {
    const d = await dist();
    const tok = 'tp1.whatever';
    const other = (await h.admin<{ id: string; code: string }>(`select id, code from countries where code <> 'GZ' limit 1`))[0]!;
    const outsider = await h.login(await h.newUser([[other.id, 'case_worker']]));
    await scan(d.id, tok, {}, outsider, gz).expect(403);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await scan(d.id, tok, {}, viewer).expect(403);
  });

  it('a distribution of another country is 404 even for a user of both', async () => {
    const other = (await h.admin<{ id: string }>(`select id from countries where code <> 'GZ' limit 1`))[0]!;
    const both = await h.login(await h.newUser([[gz, 'case_worker'], [other.id, 'case_worker']]));
    const d = await dist();
    await scan(d.id, 'tp1.x', {}, both, other.id).expect(404);
  });

  it('the 121st scan in a minute by one user is 429 scan_rate_limited with the limit', async () => {
    const d = await dist();
    const u = await h.login(await h.newUser([[gz, 'case_worker']]));
    for (let i = 0; i < 120; i++) await scan(d.id, 'tp1.nope', {}, u).expect(200);
    const res = await scan(d.id, 'tp1.nope', {}, u).expect(429);
    expect(res.body).toMatchObject({ error: 'scan_rate_limited', params: { limit: 120 } });
    // another user is not affected
    await scan(d.id, 'tp1.nope').expect(200);
  }, 120_000);
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin(url: string, text: string, params: unknown[] = []): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0061: the definer functions behind the public digital ID. */
describe('public digital id (0061)', () => {
  let db: TestDb;
  let gz: string, wb: string, loc: string, program: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const pub = () => db.asRole('app_public');
  let n = 0;
  const hex = (s: string) => a(`select encode(sha256($1::text::bytea), 'hex') as h`, [s]).then((r) => r[0]!.h as string);

  async function household(over: { status?: string; country?: string; names?: Array<[string, string | null, string | null]> } = {}) {
    const country = over.country ?? gz;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language, ref_code, approved_at)
      values ($1,$2,'staff','ar',$3,'2026-02-14T10:00:00Z') returning id`, [country, over.status ?? 'active', `TP-T-${++n}`]))[0]!.id as string;
    const people: string[] = [];
    for (const [role, ar, en] of over.names ?? [['head', 'فاطمة أبو حسن', 'Fatima Abu Hasan'], ['child', 'عمر أبو حسن', 'Omar Abu Hasan'], ['child', 'مريم خالد', 'Maryam Khaled']]) {
      people.push((await a(`insert into persons (country_id, household_id, role_in_household, name_ar, name_en, id_last4, id_number_enc)
        values ($1,$2,$3,$4,$5,'43#21','\\x00') returning id`, [country, hh, role, ar, en]))[0]!.id);
    }
    return { hh, head: people[0]!, people };
  }
  async function card(h: { hh: string; head: string }, over: { kind?: string; revoked?: boolean; country?: string } = {}) {
    const token = `tp1.t${++n}`;
    const kind = over.kind ?? 'digital';
    await a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, revoked_at, revoked_by, revoke_reason)
      values ($1,$2,$3,sha256($4::text::bytea),$5,$6,'head',$7,$8,$9)`,
      [over.country ?? gz, h.hh, kind, token, U, h.head, over.revoked ? new Date() : null, over.revoked ? U : null, over.revoked ? 'lost' : null]);
    return await hex(token);
  }
  // The timed lookup is the internal function (no grant to app_public), run as the superuser: the clock is the test's. Without a time, the real entry point as app_public.
  const lookup = async (hash: string, now?: string) => {
    if (now) return (await a(`select app.public_digital_id_at(decode($1, 'hex'), $2::timestamptz) as r`, [hash, now]))[0]!.r as Row | null;
    const r = await sql<{ r: Row | null }>`select app.public_digital_id(decode(${hash}, 'hex')) as r`.execute(pub());
    return r.rows[0]!.r;
  };
  async function dist(h: { hh: string }, over: Record<string, unknown> = {}, recipient: Record<string, unknown> = {}, country = gz) {
    const v: Record<string, unknown> = { country_id: country, ref_code: `D-${++n}`, program_id: program, title: 'Winter parcels', date: '2031-03-10', location_id: loc,
      fund_rule: 'zakat_and_sadaqah', currency: 'USD', ...over, status: 'pending' };
    const cols = Object.keys(v);
    const d = (await a(`insert into distributions (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v)))[0]!;
    const rc = { status: 'waiting', ...recipient };
    const rcols = Object.keys(rc);
    await a(`insert into distribution_recipients (country_id, distribution_id, household_id, ${rcols.join(',')}) values ($1,$2,$3,${rcols.map((_, i) => `$${i + 4}`).join(',')})`,
      [country, d.id, h.hh, ...Object.values(rc)]);
    // recipients can be added only while a distribution is open: the wanted status is set afterwards
    const status = (over.status as string | undefined) ?? 'scheduled';
    if (status !== 'pending') await a(`update distributions set status = $2 where id = $1`, [d.id, status]);
    return d;
  }
  const setIdDisplay = (country: string, v: Record<string, boolean>) =>
    a(`update countries set settings = jsonb_set(settings, '{idDisplay}', $2::jsonb) where id = $1`, [country, JSON.stringify(v)]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    program = (await a(`insert into programs (code, name_ar, name_en) values ('WID','دعم الأرامل','Widow Support') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Community centre','Deir al-Balah','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('app_public has no table privilege and may execute only the card and the rate counter', async () => {
    const p = pub();
    for (const t of ['digital_ids', 'households', 'persons', 'documents', 'distributions', 'distribution_recipients', 'rate_counters', 'enrollments']) {
      await expect(sql.raw(`select * from ${t}`).execute(p), t).rejects.toThrow(/permission denied/);
    }
    const g = await a(`select has_function_privilege('app_public', 'app.public_digital_id(bytea)', 'execute') as card,
      has_function_privilege('app_public', 'app.public_digital_id_at(bytea, timestamptz)', 'execute') as card_at,
      has_function_privilege('app_public', 'app.public_rate_hit(text, integer, integer)', 'execute') as rate,
      has_function_privilege('app_public', 'app.public_next_distributions(uuid, timestamptz)', 'execute') as next,
      has_function_privilege('app_api', 'app.public_digital_id(bytea)', 'execute') as api_card,
      has_function_privilege('app_worker', 'app.public_rate_hit(text, integer, integer)', 'execute') as worker_rate`);
    expect(g[0]).toEqual({ card: true, rate: true, card_at: false, next: false, api_card: false, worker_rate: false });
    // a caller cannot choose the time: the only card function it may run takes the hash alone
    await expect(sql`select app.public_digital_id_at(decode(${'00'.repeat(32)}, 'hex'), now())`.execute(p)).rejects.toThrow(/permission denied/);
    await expect(sql`select app.public_next_distributions(gen_random_uuid(), now())`.execute(p)).rejects.toThrow(/permission denied/);
    const defs = await a(`select proname, prosecdef, proconfig from pg_proc where proname in ('public_digital_id', 'public_digital_id_at', 'public_rate_hit', 'public_next_distributions') order by 1`);
    for (const d of defs) expect(d).toMatchObject({ prosecdef: true, proconfig: ['search_path=pg_catalog'] });
    expect(defs).toHaveLength(4);
  });

  it('the rate counter refuses a key that is not a SHA-256 digest, counts to the limit, then says how long to wait', async () => {
    const p = pub();
    await expect(sql`select app.public_rate_hit(${'ip:203.0.113.5'}, 60, 5)`.execute(p)).rejects.toMatchObject({ code: '22023' });
    const key = await hex('ip:203.0.113.5');
    const hit = async (limit = 3) => (await sql<{ r: number }>`select app.public_rate_hit(${key}, 60, ${limit}) as r`.execute(p)).rows[0]!.r;
    expect([await hit(), await hit(), await hit()]).toEqual([0, 0, 0]);
    const wait = await hit();
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    // an expired window restarts at 1
    await a(`update rate_counters set window_start = now() - interval '2 minutes' where key = $1`, [key]);
    expect(await hit()).toBe(0);
    expect((await a(`select count from rate_counters where key = $1`, [key]))[0]!.count).toBe(1);
    // no audit trigger on the counters
    expect(await a(`select 1 from audit_log where table_name = 'rate_counters'`)).toEqual([]);
  });

  it('unknown, revoked, family and inactive-household tokens all give null', async () => {
    const h = await household();
    const live = await card(h);
    expect(await lookup(live)).not.toBeNull();
    const h2 = await household();
    const revoked = await card(h2, { revoked: true });
    const h3 = await household();
    const family = await card(h3, { kind: 'family' });
    const h4 = await household({ status: 'inactive' });
    const inactive = await card(h4);
    const unknown = await hex('tp1.nothing');
    for (const hash of [revoked, family, inactive, unknown]) expect(await lookup(hash)).toBeNull();
  });

  it('returns the card fields and nothing sensitive', async () => {
    const h = await household();
    const hash = await card(h);
    await a(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, h.hh, program]);
    const [other] = [await household()];
    await dist(other); // another household's distribution
    const r = (await lookup(hash))!;
    expect(r.household).toEqual({ refCode: expect.stringMatching(/^TP-T-/), displayName: 'فاطمة أبو حسن', size: 3, country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza' } });
    expect(r.holder).toEqual({ name: 'فاطمة أبو حسن', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head' });
    expect(r.members).toEqual([{ nameAr: 'عمر', nameEn: 'Omar' }, { nameAr: 'مريم', nameEn: 'Maryam' }]);
    expect(r.programs).toEqual([{ nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }]);
    expect(r.beneficiarySince).toBe('2026-02-14');
    expect(r.nextDistributions).toEqual([]);
    expect(r.photoKey).toBeUndefined();
    const text = JSON.stringify(r);
    // the '#' in the made-up ID ending keeps it out of random ids, which can hold any four digits
    for (const bad of ['43#21', 'id_number', 'phone', 'Abu Hasan"}]', other.hh]) expect(text).not.toContain(bad);
    expect(Object.keys(r).sort()).toEqual(['beneficiarySince', 'holder', 'household', 'members', 'nextDistributions', 'programs']);
  });

  it('country display switches remove their fields', async () => {
    const h = await household({ country: wb });
    const hash = await card(h, { country: wb });
    await setIdDisplay(wb, { coveredMembers: false, programs: false, beneficiarySince: false });
    const r = (await lookup(hash))!;
    expect(Object.keys(r).sort()).toEqual(['holder', 'household', 'nextDistributions']);
    await setIdDisplay(wb, { coveredMembers: true, programs: true, beneficiarySince: true });
    expect(Object.keys((await lookup(hash))!)).toContain('members');
  });

  it('the portrait key appears only when the country turns the photo on, and only for a general uploaded image of the portrait type', async () => {
    const h = await household();
    const hash = await card(h);
    const typeId = (await a(`select document_type_id as id from upload_field_defaults where field = 'portrait_photo'`))[0]!.id;
    const doc = (status: string, key: string, type = typeId, ct = 'image/png') => a(
      `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, sha256, size_bytes, content_type, status, uploaded_at)
       values ($1,$2,$3,$4,'general',$5,$6,10,$7,$8,now())`, [gz, h.hh, h.head, type, key, '0'.repeat(64), ct, status]);
    await doc('uploaded', 'docs/portrait-1.png');
    expect((await lookup(hash))!.photoKey).toBeUndefined(); // off by default
    await setIdDisplay(gz, { photo: true });
    expect((await lookup(hash))!.photoKey).toBe('docs/portrait-1.png');
    const other = (await a(`select id from document_types where name_en = 'National ID/Passport'`))[0]!.id;
    await doc('uploaded', 'docs/id-scan.png', other);
    expect((await lookup(hash))!.photoKey).toBe('docs/portrait-1.png');
    await setIdDisplay(gz, { photo: false });
    expect((await lookup(hash))!.photoKey).toBeUndefined();
  });

  it('the definer owner can read only the portrait rows of documents (an uploaded general image of the portrait type)', async () => {
    const h = await household();
    const typeId = (await a(`select document_type_id as id from upload_field_defaults where field = 'portrait_photo'`))[0]!.id;
    const other = (await a(`select id from document_types where name_en = 'National ID/Passport'`))[0]!.id;
    const medical = (await a(`select id from document_types where area = 'medical' limit 1`))[0]!.id;
    const ins = (type: string, area: string, key: string, status = 'uploaded', ct = 'image/png') => a(
      `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, sha256, size_bytes, content_type, status, uploaded_at)
       values ($1,$2,$3,$4,$5,$6,$7,10,$8,$9,now())`, [gz, h.hh, h.head, type, area, key, '1'.repeat(64), ct, status]);
    await ins(typeId, 'general', 'own/portrait.png');
    await ins(other, 'general', 'own/id-scan.png');
    await ins(medical, 'medical', 'own/medical.png');
    await ins(typeId, 'general', 'own/portrait.pdf', 'uploaded', 'application/pdf');
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      await c.query('set role app_owner');
      const seen = (await c.query(`select s3_key from documents where s3_key like 'own/%' order by 1`)).rows.map((r) => r.s3_key);
      expect(seen).toEqual(['own/portrait.png']);
    } finally {
      await c.end();
    }
  });

  describe('next distributions (design 12.11)', () => {
    // Asia/Gaza is UTC+2 in winter: 2031-03-10 23:00 local is 21:00Z.
    it('a distribution ending at 23:00 local today is shown at 22:59 and not at 23:01', async () => {
      const h = await household();
      const hash = await card(h);
      await dist(h, { date: '2031-03-10', start_time: '09:00', end_time: '23:00' });
      const at = async (t: string) => (await lookup(hash, t))!.nextDistributions as Row[];
      expect(await at('2031-03-10T20:59:00Z')).toHaveLength(1); // 22:59 local
      expect(await at('2031-03-10T21:00:00Z')).toHaveLength(0); // 23:00 local: over
      expect(await at('2031-03-10T21:01:00Z')).toHaveLength(0);
      expect((await at('2031-03-09T10:00:00Z'))[0]).toEqual({ name: 'Winter parcels', date: '2031-03-10', start: '09:00', end: '23:00', location: { name: 'Community centre', address: 'Deir al-Balah' } });
    });

    it('a distribution with no end time lasts until the end of its day', async () => {
      const h = await household();
      const hash = await card(h);
      await dist(h, { date: '2031-03-10' });
      expect(((await lookup(hash, '2031-03-10T21:59:00Z'))!.nextDistributions as Row[])).toHaveLength(1); // 23:59 local
      expect(((await lookup(hash, '2031-03-10T22:00:00Z'))!.nextDistributions as Row[])).toHaveLength(0); // midnight
    });

    it('only scheduled distributions and only waiting recipients, of an active household', async () => {
      const h = await household();
      const hash = await card(h);
      const now = '2031-03-01T00:00:00Z';
      const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
        ['pending', { status: 'pending' }, {}], ['cancelled', { status: 'cancelled' }, {}], ['closed', { status: 'closed' }, {}],
        ['collected', {}, { status: 'collected' }], ['removed', {}, { status: 'removed' }], ['absent', {}, { status: 'absent' }],
      ];
      for (const [, d, r] of cases) await dist(h, { date: '2031-03-10', ...d }, r);
      expect((await lookup(hash, now))!.nextDistributions).toEqual([]);
      await dist(h, { date: '2031-03-11', title: 'Live one' });
      expect(((await lookup(hash, now))!.nextDistributions as Row[]).map((x) => x.name)).toEqual(['Live one']);
      await a(`update households set status = 'inactive' where id = $1`, [h.hh]);
      expect(await lookup(hash, now)).toBeNull();
    });

    it('nearest first, three at most', async () => {
      const h = await household();
      const hash = await card(h);
      for (const [d, t] of [['2031-03-14', 'E'], ['2031-03-11', 'B'], ['2031-03-10', 'A'], ['2031-03-12', 'C'], ['2031-03-13', 'D']]) await dist(h, { date: d, title: t });
      expect(((await lookup(hash, '2031-03-01T00:00:00Z'))!.nextDistributions as Row[]).map((x) => x.name)).toEqual(['A', 'B', 'C']);
    });

    it('a zakat-only distribution needs the recipient to be eligible on its date', async () => {
      const h = await household();
      const hash = await card(h);
      await dist(h, { date: '2031-03-10', fund_rule: 'zakat_only', title: 'Zakat' }, {});
      const now = '2031-03-01T00:00:00Z';
      expect(((await lookup(hash, now))!.nextDistributions as Row[])).toHaveLength(0);
      const [asmt] = await a(`insert into zakat_assessments (country_id, person_id, answers, outcome, change_reason_kind) values ($1,$2,'{}','eligible','intake') returning id`, [gz, h.head]);
      await a(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2030-01-01',$3)`, [gz, h.head, asmt!.id]);
      expect(((await lookup(hash, now))!.nextDistributions as Row[]).map((x) => x.name)).toEqual(['Zakat']);
    });

    it('a country that hides dates or places gets neither', async () => {
      const h = await household({ country: wb });
      const hash = await card(h, { country: wb });
      const wbLoc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [wb]))[0]!.id;
      await dist(h, { date: '2031-03-10', start_time: '09:00', end_time: '12:00', location_id: wbLoc }, {}, wb);
      await setIdDisplay(wb, { distributionDates: false, distributionLocations: false });
      expect((await lookup(hash, '2031-03-01T00:00:00Z'))!.nextDistributions).toEqual([{ name: 'Winter parcels' }]);
      await setIdDisplay(wb, { distributionDates: true, distributionLocations: true });
      expect((await lookup(hash, '2031-03-01T00:00:00Z'))!.nextDistributions[0]).toMatchObject({ date: '2031-03-10', location: { name: 'Hall' } });
    });
  });
});

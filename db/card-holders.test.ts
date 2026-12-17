import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { migrateThrough } from './staged-migrate';
import { migrate } from './migrate';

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

/** 0054: cardholders and the 'digital' kind. */
describe('card holders (0054)', () => {
  let db: TestDb;
  let gz: string, wb: string;
  let oldHh: string, oldHead: string, oldSpouse: string, revokedHh: string, revokedHead: string;
  let hashes: Record<string, string> = {};
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;
  const household = async (country = gz) =>
    (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id as string;
  const person = async (hh: string, role: string, country = gz) =>
    (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,$3,'P') returning id`, [country, hh, role]))[0]!.id as string;
  const card = (hh: string, kind: string, holder: string | null, role: string | null = holder ? 'head' : null, country = gz) =>
    a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role)
       values ($1,$2,$3, sha256(($4)::text::bytea), $5, $6, $7) returning *`, [country, hh, kind, `h${n++}`, U, holder, role]);

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0053');
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    // cards that exist before 0054: a live family card, and a revoked one that has since been replaced
    oldHh = await household();
    oldHead = await person(oldHh, 'head');
    oldSpouse = await person(oldHh, 'spouse');
    revokedHh = await household();
    revokedHead = await person(revokedHh, 'head');
    for (const [hh, i] of [[oldHh, 'a'], [revokedHh, 'b']] as const) {
      await a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', sha256($3::text::bytea), $4)`, [gz, hh, `legacy-${i}`, U]);
    }
    await a(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1`, [revokedHh, U]);
    await a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', sha256('legacy-c'::text::bytea), $3)`, [gz, revokedHh, U]);
    hashes = Object.fromEntries((await a(`select household_id, revoked_at is null live, encode(token_hash,'hex') h from digital_ids`)).map((r) => [`${r.household_id}:${r.live}`, r.h]));
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('0054 backfill keeps every existing family token valid and sets holder to head', async () => {
    const rows = await a(`select household_id, holder_person_id, holder_role, revoked_at, encode(token_hash,'hex') h, token_ciphertext from digital_ids where kind = 'family'`);
    expect(rows).toHaveLength(3);
    const live = rows.find((r) => r.household_id === oldHh)!;
    expect(live).toMatchObject({ holder_person_id: oldHead, holder_role: 'head', revoked_at: null, token_ciphertext: null });
    expect(live.h).toBe(hashes[`${oldHh}:true`]);
    for (const r of rows.filter((x) => x.household_id === revokedHh)) {
      expect(r.holder_person_id).toBe(revokedHead);
      expect(r.holder_role).toBe('head');
    }
    expect(rows.filter((r) => r.revoked_at === null)).toHaveLength(2);
    // the audit log carries no backfill noise and no token
    expect((await a(`select count(*)::int c from audit_log where table_name = 'digital_ids' and action = 'UPDATE'`))[0]!.c).toBe(1);
  });

  it('two live digital tokens for different holders of one household are allowed; two for the same holder are refused', async () => {
    const hh = await household();
    const head = await person(hh, 'head');
    const spouse = await person(hh, 'spouse');
    await card(hh, 'digital', head, 'head');
    await card(hh, 'digital', spouse, 'spouse');
    await expect(card(hh, 'digital', head, 'head')).rejects.toMatchObject({ code: '23505' });
    await expect(card(hh, 'digital', spouse, 'spouse')).rejects.toMatchObject({ code: '23505' });
    // a family (printed) card for the same holder is a different kind
    await card(hh, 'family', head, 'head');
    await card(hh, 'family', spouse, 'spouse');
    // revoking the head's digital card lets a new one be issued; the spouse's is untouched
    await a(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'digital' and holder_person_id = $3`, [hh, U, head]);
    await card(hh, 'digital', head, 'head');
    expect((await a(`select 1 from digital_ids where household_id = $1 and kind = 'digital' and revoked_at is null`, [hh]))).toHaveLength(2);
  });

  it('a digital ID needs a holder; holder and role come together; the holder is a person of that country', async () => {
    const hh = await household();
    const head = await person(hh, 'head');
    await expect(card(hh, 'digital', null)).rejects.toMatchObject({ code: '23514' });
    await expect(card(hh, 'digital', head, null)).rejects.toMatchObject({ code: '23514' });
    await expect(card(hh, 'digital', head, 'owner')).rejects.toMatchObject({ code: '23514' });
    const other = await household(wb);
    await expect(card(other, 'digital', head, 'head', wb)).rejects.toMatchObject({ code: '23503' });
    await card(hh, 'digital', head, 'representative');
  });

  it("'distribution' is still tied to a distribution, and 'digital' must not have one", async () => {
    const hh = await household();
    const head = await person(hh, 'head');
    await expect(card(hh, 'distribution', null)).rejects.toMatchObject({ code: '23514' });
    await expect(card(hh, 'bogus', head)).rejects.toMatchObject({ code: '23514' });
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    const dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'T-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    await expect(a(`insert into digital_ids (country_id, household_id, kind, distribution_id, token_hash, issued_by, holder_person_id, holder_role)
      values ($1,$2,'digital',$3, sha256('dd'::text::bytea), $4, $5, 'head')`, [gz, hh, dist, U, head])).rejects.toMatchObject({ code: '23514' });
    await a(`insert into digital_ids (country_id, household_id, kind, distribution_id, token_hash, issued_by) values ($1,$2,'distribution',$3, sha256('dd2'::text::bytea), $4)`, [gz, hh, dist, U]);
  });

  it('the guard freezes holder and ciphertext; the audit log never holds the ciphertext', async () => {
    const hh = await household();
    const head = await person(hh, 'head');
    const spouse = await person(hh, 'spouse');
    const [c] = await card(hh, 'digital', head, 'head');
    await expect(a(`update digital_ids set holder_person_id = $2, holder_role = 'spouse' where id = $1`, [c!.id, spouse])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`update digital_ids set token_ciphertext = '\\x01' where id = $1`, [c!.id])).rejects.toMatchObject({ code: '23514' });
    const [d] = await a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, token_ciphertext)
      values ($1,$2,'digital', sha256('ct'::text::bytea), $3, $4, 'spouse', '\\xdeadbeef') returning id`, [gz, hh, U, spouse]);
    const audit = await a(`select after ? 'token_ciphertext' as leaked from audit_log where table_name = 'digital_ids' and row_id = $1`, [d!.id]);
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((x) => x.leaked === false)).toBe(true);
  });

  it('the old (household, kind, distribution) live index is gone, the holder-aware one exists', async () => {
    const idx = await a(`select indexdef from pg_indexes where tablename = 'digital_ids' and indexname = 'digital_ids_one_live'`);
    expect(idx[0]!.indexdef).toContain('holder_person_id');
    void oldSpouse;
  });
});

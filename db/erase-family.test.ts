import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { ID_LAST4, insertRow, seedFamilyExtras, seedFullFamily, type FamilyExtras, type FullFamily } from './full-family';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CM = 'aaaaaaaa-0000-0000-0000-000000000001';
const WORKER = 'aaaaaaaa-0000-0000-0000-000000000002';
const ADMIN = 'aaaaaaaa-0000-0000-0000-000000000003';

describe('deleting a family (0117, 0118)', () => {
  let db: TestDb;
  let c: pg.Client;
  let gz: string, wb: string, programId: string, locationId: string;
  const q = async (t: string, p: unknown[] = []): Promise<Row[]> => (await c.query(t, p)).rows as Row[];
  const one = async (t: string, p: unknown[] = []): Promise<Row> => (await q(t, p))[0]!;
  const as = (user: string, countries = [gz]) => db.asRole('app_api', countries, user);
  const worker = () => db.asRole('app_worker');
  const add = (t: string, v: Record<string, unknown>) => insertRow(c, t, v);
  let marks = 0;

  /** A family with traces everywhere; its distribution is closed, long ago. */
  const family = async (): Promise<{ f: FullFamily; x: FamilyExtras; mark: string }> => {
    const mark = `zzmark${++marks}zz`;
    const f = await seedFullFamily(c, { countryId: gz, userId: CM, programId, locationId, mark });
    const x = await seedFamilyExtras(c, f, { countryId: gz, userId: CM, programId, mark });
    await q(`update distributions set status = 'closed', closed_at = now(), closed_by = $2 where id = $1`, [x.distributionId, CM]);
    return { f, x, mark };
  };
  const plain = async (status = 'active') => {
    const h = await add('households', { country_id: gz, status, intake_source: 'staff', preferred_language: 'ar' });
    const p = await add('persons', { country_id: gz, household_id: h.id, role_in_household: 'head', name_en: 'Plain' });
    return { h: h.id as string, p: p.id as string };
  };
  const request = async (h: string, user = CM, reason = 'request', countries = [gz]) => (await sql<Row>`select app.request_erasure(${h}::uuid, ${reason}) as id`.execute(as(user, countries))).rows[0]!.id as string;
  const due = (id: string) => q(`update erasures set run_after = now() - interval '1 minute' where id = $1`, [id]);
  const run = async (id: string) => (await sql<Row>`select app.erase_family(${id}::uuid) as r`.execute(worker())).rows[0]!.r as Row;
  const erase = async (h: string) => { const id = await request(h); await due(id); return { id, r: await run(id) }; };
  const blockers = async (h: string) => (await sql<Row>`select code, clears_on::text from app.erasure_blockers(${h}::uuid)`.execute(as(CM))).rows;
  const tables = async () => (await q(`select c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'`)).map((r) => r.t as string);
  /** Every table that still holds `text` anywhere in a row (bytea too: the marker is also kept as raw bytes). */
  const holding = async (text: string) => {
    const hex = Buffer.from(text).toString('hex');
    const out: string[] = [];
    for (const t of await tables()) if ((await q(`select 1 from "${t}" x where x::text ilike $1 or x::text like $2 limit 1`, [`%${text}%`, `%${hex}%`])).length) out.push(t);
    return out;
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    c = new pg.Client({ connectionString: db.url });
    await c.connect();
    gz = (await one(`select id from countries where code = 'GZ'`)).id;
    wb = (await one(`select id from countries where code = 'WB'`)).id;
    await q(`insert into users (id, email, name_en) values ($1,'cm@x.org','CM'), ($2,'cw@x.org','CW'), ($3,'sa@x.org','SA')`, [CM, WORKER, ADMIN]);
    await q(`insert into user_country_roles (user_id, country_id, role) values ($1,$4,'country_manager'), ($2,$4,'case_worker'), ($3,$4,'system_admin')`, [CM, WORKER, ADMIN, gz]);
    await q(`select set_config('app.user_id', $1, false)`, [CM]); // an assistance event needs who logged it
    programId = (await one(`insert into programs (code, name_ar, name_en) values ('ERA','y','P') returning id`)).id;
    locationId = (await one(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz])).id;
  });
  afterAll(async () => { await c?.end(); await db?.stop(); });

  describe('the request', () => {
    it('is the Country Manager\'s alone: a Case Worker, a System Admin and another country are refused', async () => {
      const { h } = await plain();
      await expect(request(h, WORKER)).rejects.toMatchObject({ code: '42501' });
      await expect(request(h, ADMIN)).rejects.toMatchObject({ code: '42501' });
      await expect(request(h, CM, 'request', [wb])).rejects.toMatchObject({ code: '42501' });
      const id = await request(h);
      expect(await one(`select status, reason, requested_by, run_after - requested_at = interval '7 days' as week from erasures where id = $1`, [id])).toEqual({ status: 'waiting', reason: 'request', requested_by: CM, week: true });
      await expect(request(h)).rejects.toMatchObject({ code: '23505' });
    });

    it('can be cancelled by the Country Manager until it runs, and asked for again', async () => {
      const { h } = await plain();
      const id = await request(h, CM, 'left');
      const cancel = async (e: string, user = CM) => (await sql<Row>`select app.cancel_erasure(${e}::uuid) as ok`.execute(as(user))).rows[0]!.ok;
      await expect(cancel(id, WORKER)).rejects.toMatchObject({ code: '42501' });
      expect(await cancel(id)).toBe(true);
      expect(await cancel(id)).toBe(false);
      await due(id);
      expect(await run(id)).toEqual({ result: 'skipped' });
      expect(await one(`select name_en from persons where household_id = $1`, [h])).toEqual({ name_en: 'Plain' });
      const { id: second } = await erase(h);
      expect(await cancel(second)).toBe(false);
    });

    it('cannot be written past its functions', async () => {
      const { h } = await plain();
      await expect(sql`insert into erasures (country_id, household_id, reason, requested_by) values (${gz}::uuid, ${h}::uuid, 'left', ${CM}::uuid)`.execute(as(CM))).rejects.toMatchObject({ code: '42501' });
      await expect(sql`update households set erased_at = now() where id = ${h}::uuid`.execute(as(CM))).rejects.toMatchObject({ code: '42501' });
      await expect(sql`select app.erase_family(${randomUUID()}::uuid)`.execute(as(CM))).rejects.toMatchObject({ code: '42501' });
    });
  });

  describe('what must be settled first', () => {
    const blocked = async (h: string, code: string) => {
      expect((await blockers(h)).map((b) => b.code)).toEqual([code]);
      await expect(request(h)).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^erasure_blocked/) });
    };
    const event = (h: string, p: string, over: Record<string, unknown> = {}) => add('assistance_events', { country_id: gz, household_id: h, person_id: p, collected_by_person_id: p, program_id: programId, type: 'food_parcel', method: 'cash',
      amount_minor: 100, currency: 'USD', fund: 'zakat', funding_source: 'held_trust', event_date: '2026-01-10', usd_per_unit: '1', usd_amount_minor: 100, flag_needs_review: true, source: 'web', ...over });
    const listed = async (h: string, date: string, status: string) => {
      const d = await add('distributions', { country_id: gz, ref_code: randomUUID().slice(0, 12), program_id: programId, title: 'D', date, location_id: locationId, fund_rule: 'zakat_and_sadaqah', currency: 'USD' });
      const r = await add('distribution_recipients', { country_id: gz, distribution_id: d.id, household_id: h });
      if (status !== 'pending') await q(`update distributions set status = $2 where id = $1`, [d.id, status]);
      return { d: d.id as string, r: r.id as string };
    };

    it('money held or owed, in any currency: zero in one and one minor unit in another still blocks', async () => {
      const { h, p } = await plain();
      const post = (currency: string, amount: number, kind: Record<string, unknown>) => as(CM).transaction().execute(async (tx) => {
        const account = async (k: string, person: string | null) => (await sql<Row>`select app.ensure_account(${gz}::uuid, ${k}, ${person}::uuid, ${currency}) as id`.execute(tx)).rows[0]!.id as string;
        const [held, pool] = [await account('held', p), await account(amount > 0 ? 'zakat_received' : 'zakat_paid_out', null)];
        const v = { country_id: gz, person_id: p, ...kind };
        const id = (await sql<Row>`insert into ledger_journals (${sql.raw(Object.keys(v).join(', '))}) values (${sql.join(Object.values(v))}) returning id`.execute(tx)).rows[0]!.id as string;
        await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${id}::uuid, ${held}::uuid, ${currency}, ${amount}), (${gz}::uuid, ${id}::uuid, ${pool}::uuid, ${currency}, ${-amount})`.execute(tx);
      });
      await post('USD', 500, { kind: 'receipt', donor_ref: 'D-1' });
      await blocked(h, 'held_balance');
      await post('USD', -500, { kind: 'spend', scope: 'rent' });
      expect(await blockers(h)).toEqual([]);
      await post('ILS', 1, { kind: 'receipt', donor_ref: 'D-1' });
      await blocked(h, 'held_balance');
    });

    it('an event to review, a held journal, an open reversal', async () => {
      const a = await plain();
      await event(a.h, a.p);
      await blocked(a.h, 'event_review');

      const b = await plain();
      const settled = await event(b.h, b.p, { fund: 'sadaqah', funding_source: 'pool', flag_needs_review: false });
      expect(await blockers(b.h)).toEqual([]);
      await sql`insert into reversal_requests (country_id, target, event_id, reason) values (${gz}::uuid, 'event', ${settled.id}::uuid, 'recorded by mistake')`.execute(as(CM));
      await blocked(b.h, 'open_reversal');

      const d = await plain();
      const e = await event(d.h, d.p);
      await q(`insert into field_held_journals (event_id, country_id) values ($1,$2)`, [e.id, gz]);
      expect((await blockers(d.h)).map((x) => x.code)).toEqual(['held_journal', 'event_review']);
    });

    it('a distribution that is not over: until the family is taken off it', async () => {
      const { h } = await plain();
      const { r } = await listed(h, '2031-01-10', 'pending');
      await blocked(h, 'open_distribution');
      await q(`update distribution_recipients set status = 'removed' where id = $1`, [r]);
      expect(await blockers(h)).toEqual([]);
    });

    it('a distribution of the last 14 days, because phones still hold it: the date it clears is given', async () => {
      const { h } = await plain();
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      await listed(h, day(-20), 'closed');
      expect(await blockers(h)).toEqual([]);
      await listed(h, day(-3), 'closed');
      expect(await blockers(h)).toEqual([{ code: 'recent_distribution', clears_on: day(11) }]);
      await expect(request(h)).rejects.toMatchObject({ code: 'BR422' });
    });

    it('a blocker that came up during the wait stops the deletion and is noted', async () => {
      const { h } = await plain();
      const id = await request(h);
      await listed(h, '2031-01-10', 'pending');
      await due(id);
      expect(await run(id)).toEqual({ result: 'blocked', blockers: ['open_distribution'] });
      expect(await one(`select status, blocked_by from erasures where id = $1`, [id])).toEqual({ status: 'waiting', blocked_by: ['open_distribution'] });
      expect(await one(`select name_en from persons where household_id = $1`, [h])).toEqual({ name_en: 'Plain' });
    });
  });

  describe('the deletion', () => {
    it('is not run before its time', async () => {
      const { h } = await plain();
      const id = await request(h);
      expect(await run(id)).toEqual({ result: 'skipped' });
    });

    it('leaves nothing personal, in no table and in no log entry, and keeps the money and the people\'s ids', async () => {
      const { f, x, mark } = await family();
      const e164 = (await one(`select e164 from phone_numbers where id = $1`, [f.phoneId])).e164 as string;
      const money = async () => ({
        events: await q(`select * from assistance_events where household_id = $1`, [f.householdId]),
        wakalah: await q(`select id, scopes, witness_name, consent_method from wakalah_authorizations where person_id = $1`, [f.headId]),
        zakat: await q(`select id, outcome, reasons from zakat_assessments where person_id = $1`, [f.headId]),
      });
      const before = await money();
      expect(await holding(ID_LAST4)).toEqual(expect.arrayContaining(['persons', 'import_rows'])); // the search does find it before
      const { id, r } = await erase(f.householdId);
      expect(r.result).toBe('erased');
      expect(await money()).toEqual(before);
      // the wakalah stays whole, with its witnesses: it is the authority for past payments
      expect(await holding(mark)).toEqual(['wakalah_authorizations']);
      expect(await holding(e164)).toEqual([]);
      expect(await holding(ID_LAST4)).toEqual([]);
      expect(await q(`select name_ar, name_en, dob, gender, details, role_in_household from persons where id = $1`, [f.headId])).toEqual([{ name_ar: 'محذوف', name_en: 'Removed', dob: null, gender: null, details: null, role_in_household: 'head' }]);
      const hh = await one(`select * from households where id = $1`, [f.householdId]);
      expect(hh).toMatchObject({ status: 'inactive', address: null, housing: null, head_sort_name: null, family_type: null });
      expect(hh.ref_code).toMatch(/^FF-/);
      expect(hh.erased_at).not.toBeNull();
      // what is left to delete outside: every photo, document and reply, every Twilio record; not the receipts
      const items = await q(`select kind, ref from erasure_items where erasure_id = $1`, [id]);
      const of = (kind: string) => items.filter((i) => i.kind === kind).map((i) => i.ref as string);
      expect(of('file').filter((k) => !k.startsWith('thumbnails/')).sort()).toEqual(x.files.filter((k) => !k.startsWith('thumbnails/')).sort());
      expect(of('file')).toEqual(expect.arrayContaining(x.files));
      for (const k of x.kept) expect(of('file')).not.toContain(k);
      expect(of('twilio').sort()).toEqual([...x.sids].sort());
      expect(await q(`select id from documents where household_id = $1`, [f.householdId])).toEqual([{ id: x.proofId }]);
      expect((await one(`select status, erased_at is not null as e, done_at from erasures where id = $1`, [id]))).toEqual({ status: 'finishing', e: true, done_at: null });
      // the entry the restore step replays from: ids and counts
      const log = await one(`select reason, context from audit_log where action = 'family_erased' and context ->> 'erasureId' = $1`, [id]);
      expect(log).toMatchObject({ reason: null, context: { countryId: gz, householdId: f.householdId, reason: 'request', requestedBy: CM } });
      expect(log.context.counts).toMatchObject({ persons: 3, documents: 2, case_notes: 1, phone_numbers: 1 });
      // a second run changes nothing
      expect(await run(id)).toEqual({ result: 'skipped' });
    });

    it('does not touch the neighbour: a shared phone stays with what belongs to the other family', async () => {
      const { f } = await family();
      await add('person_contacts', { country_id: gz, person_id: f.neighbourHeadId, phone_number_id: f.phoneId, contact_role: 'own' });
      await add('person_relations', { country_id: gz, person_id: f.neighbourHeadId, related_person_id: f.headId, relation: 'father' });
      await q(`insert into zakat_assessments (country_id, person_id, answers, outcome, change_reason_kind, created_at) values ($1,$2,'{"sayyid":"yes","cash":"5"}','eligible','change', now())`, [gz, f.headId]);
      const shared = await add('consent_exceptions', { country_id: gz, kind: 'shared_across_households', phone_number_id: f.phoneId, household_ids: [f.householdId, f.neighbourId],
        detail: { e164: '+970', persons: [{ personId: f.headId, householdId: f.householdId }, { personId: f.neighbourHeadId, householdId: f.neighbourId }] } });
      const neighbour = () => one(`select h.status, p.name_en, (select count(*)::int from person_contacts k where k.person_id = p.id) contacts, (select count(*)::int from person_relations r where r.person_id = p.id) relations
        from households h join persons p on p.household_id = h.id where h.id = $1`, [f.neighbourId]);
      const before = await neighbour();
      expect((await erase(f.householdId)).r.result).toBe('erased');
      expect(await neighbour()).toEqual(before);
      expect(await q(`select id from phone_numbers where id = $1`, [f.phoneId])).toHaveLength(1);
      expect(await one(`select household_ids, detail -> 'persons' as persons from consent_exceptions where id = $1`, [shared.id])).toEqual({ household_ids: [f.neighbourId], persons: [{ personId: f.neighbourHeadId, householdId: f.neighbourId }] });
      // the STOP of the number still counts for the family that keeps it
      expect(await q(`select 1 from messaging_consents where phone_number_id = $1 and person_id is null and status = 'withdrawn'`, [f.phoneId])).toHaveLength(1);
      // the child's result depends on the father's lineage, and on nothing else of him
      expect((await q(`select answers from zakat_assessments where person_id = $1 order by created_at desc`, [f.headId])).map((r) => r.answers)).toEqual([{ sayyid: 'yes' }, {}]);
    });

    it('waits when a message to the family is on its way', async () => {
      const { f } = await family();
      await q(`update outbox_messages set status = 'processing' where household_id = $1`, [f.householdId]);
      const { id, r } = await erase(f.householdId);
      expect(r).toEqual({ result: 'later' });
      await q(`update outbox_messages set status = 'queued' where household_id = $1`, [f.householdId]);
      expect((await run(id)).result).toBe('erased');
      expect(await one(`select status, suppress_reason, body from outbox_messages where household_id = $1`, [f.householdId])).toEqual({ status: 'suppressed', suppress_reason: 'data_erased', body: '-' });
    });

    it('is all or nothing: one column left over rolls everything back', async () => {
      const { f, mark } = await family();
      const id = await request(f.householdId);
      await due(id);
      await q(`create function app.t_keep() returns trigger language plpgsql as $$ begin new.reason := old.reason; return new; end $$`);
      await q(`create trigger zz_keep before update on assessment_reviews for each row execute function app.t_keep()`);
      try {
        await expect(run(id)).rejects.toMatchObject({ message: expect.stringMatching(/^erasure_leftovers: assessment_reviews.reason$/) });
      } finally {
        await q(`drop trigger zz_keep on assessment_reviews`);
        await q(`drop function app.t_keep()`);
      }
      expect(await one(`select name_en from persons where id = $1`, [f.headId])).toEqual({ name_en: mark });
      expect(await one(`select status from erasures where id = $1`, [id])).toEqual({ status: 'waiting' });
    });
  });

  describe('afterwards', () => {
    let f: FullFamily;
    let x: FamilyExtras;
    beforeAll(async () => {
      ({ f, x } = await family());
      expect((await erase(f.householdId)).r.result).toBe('erased');
    });

    it('nothing personal can be written again', async () => {
      const refused = async (statement: ReturnType<typeof sql>, code = 'BR410') => expect(statement.execute(as(CM))).rejects.toMatchObject({ code });
      await refused(sql`update persons set name_en = 'Back' where id = ${f.headId}::uuid`);
      await refused(sql`insert into persons (country_id, household_id, role_in_household, name_en) values (${gz}::uuid, ${f.householdId}::uuid, 'sibling', 'New')`);
      await refused(sql`update households set status = 'active' where id = ${f.householdId}::uuid`);
      await refused(sql`update households set address = '{"a":1}' where id = ${f.householdId}::uuid`);
      await refused(sql`insert into case_notes (country_id, household_id, body) values (${gz}::uuid, ${f.householdId}::uuid, 'x')`);
      await refused(sql`insert into person_contacts (country_id, person_id, contact_role) values (${gz}::uuid, ${f.headId}::uuid, 'own')`);
      await refused(sql`insert into enrollments (country_id, household_id, program_id, status) values (${gz}::uuid, ${f.householdId}::uuid, ${programId}::uuid, 'active')`);
      await refused(sql`insert into household_links (country_id, household_id, linked_household_id, reason) values (${gz}::uuid, ${f.neighbourId}::uuid, ${f.householdId}::uuid, 'relative')`);
    });

    it('app_api gets nothing from the setting the deletion uses', async () => {
      const trying = (statement: ReturnType<typeof sql>) => as(CM).transaction().execute(async (tx) => {
        await sql`select set_config('app.erasing', 'on', true)`.execute(tx);
        return statement.execute(tx);
      });
      await expect(trying(sql`update persons set name_en = 'Back' where id = ${f.headId}::uuid`)).rejects.toMatchObject({ code: 'BR410' });
      await expect(trying(sql`update households set erased_at = null where id = ${f.householdId}::uuid`)).rejects.toMatchObject({ code: '42501' });
      await expect(trying(sql`update zakat_assessments set answers = '{}' where person_id = ${f.headId}::uuid`)).rejects.toMatchObject({ code: '42501' });
      await expect(trying(sql`update messaging_consents set evidence = null where person_id = ${f.headId}::uuid`)).rejects.toThrow();
      await expect(trying(sql`delete from intake_files where person_id = ${f.headId}::uuid`)).rejects.toMatchObject({ code: '42501' });
      await expect(trying(sql`update collection_files set removed_at = now() where collection_id = ${x.collectionId}::uuid`)).rejects.toMatchObject({ code: '42501' });
    });

    it('a photo a phone still sends is put on the list to delete, the signature is taken', async () => {
      const send = (kind: string) => sql`select app.complete_collection_file(collection_id, kind, sha256, size) from collection_files where collection_id = ${x.collectionId}::uuid and kind = ${kind}`.execute(as(CM));
      const item = () => one(`select i.id, i.done_at from erasure_items i join collection_files f on f.s3_key = i.ref where f.collection_id = $1 and f.kind = 'family_photo'`, [x.collectionId]);
      await q(`update erasure_items set done_at = now() where id = $1`, [(await item()).id]);
      await send('family_photo');
      expect((await item()).done_at).toBeNull();
      expect((await one(`select uploaded_at from collection_files where collection_id = $1 and kind = 'family_photo'`, [x.collectionId])).uploaded_at).toBeNull();
      await send('signature');
      expect((await one(`select uploaded_at is not null as up from collection_files where collection_id = $1 and kind = 'signature'`, [x.collectionId])).up).toBe(true);
    });

    it('the nightly jobs leave the family out', async () => {
      await sql`select app.mark_expired_for_review()`.execute(worker());
      await sql`select app.open_outside_aid_reviews(now())`.execute(worker());
      expect(await q(`select 1 from review_items where household_id = $1 and status = 'open'`, [f.householdId])).toEqual([]);
      expect((await sql<Row>`select id from app.retag_households(null, 100000) id`.execute(worker())).rows.map((r) => r.id)).not.toContain(f.householdId);
      expect((await sql<Row>`select household_id from app.recheck_candidates(null)`.execute(worker())).rows.map((r) => r.household_id)).not.toContain(f.householdId);
      expect((await sql<Row>`select id from app.home_match_households()`.execute(worker())).rows.map((r) => r.id)).not.toContain(f.householdId);
      expect((await sql<Row>`select id from app.suggestion_households(null, 100000)`.execute(worker())).rows.map((r) => r.id)).not.toContain(f.householdId);
    });
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { FakeTwilio, type ActiveConfig } from '@bms/messaging';
import { startTestDb, type TestDb } from '@bms/test-db';
import { insertRow } from '../../../../db/full-family';
import { ERASURE_ATTEMPTS, runErasureNightly } from './erasure-nightly';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('the nightly deletion of personal data', () => {
  let db: TestDb;
  let c: pg.Client;
  let gz: string;
  let eg: string;
  let user: string;
  let twilio: FakeTwilio;
  let deleted: string[];
  let refuse: string | null;
  let logs: Record<string, unknown>[];
  const q = async (t: string, p: unknown[] = []): Promise<Row[]> => (await c.query(t, p)).rows as Row[];
  const add = (t: string, v: Record<string, unknown>) => insertRow(c, t, v);
  const config = { current: () => Promise.resolve({ accountSid: 'AC1', apiKeySid: 'SK1', apiKeySecret: 'x' } as ActiveConfig) };
  const run = () => runErasureNightly({
    db: db.asRole('app_worker'), messaging: { config, twilio }, log: (l) => void logs.push(l),
    files: { delete: (k) => (k === refuse ? Promise.reject(new Error(`cannot delete ${k}`)) : (deleted.push(k), Promise.resolve())) },
  });
  const family = async (over: Record<string, unknown> = {}, name = 'Someone') => {
    const h = await add('households', { country_id: gz, status: 'active', intake_source: 'staff', preferred_language: 'ar', ...over });
    await add('persons', { country_id: h.country_id, household_id: h.id, role_in_household: 'head', name_en: name });
    return h.id as string;
  };
  const document = async (h: string) => {
    const type = (await q(`select id from document_types where area = 'general' limit 1`))[0]!.id;
    const key = `documents/${randomBytes(6).toString('hex')}`;
    const person = (await q(`select id from persons where household_id = $1`, [h]))[0]!.id;
    await add('documents', { country_id: gz, household_id: h, person_id: person, document_type_id: type, area: 'general', s3_key: key, content_type: 'application/pdf', size_bytes: 10, sha256: randomBytes(32).toString('hex'), status: 'uploaded', uploaded_at: new Date() });
    return key;
  };
  const ask = async (h: string, runAfter: string) => (await add('erasures', { country_id: gz, household_id: h, reason: 'request', requested_by: user, run_after: new Date(Date.now() + Number(runAfter) * 60_000) })).id as string;
  const nameOf = async (h: string) => (await q(`select name_en from persons where household_id = $1`, [h]))[0]!.name_en;
  const erasure = async (id: string) => (await q(`select status, erased_at is not null as erased from erasures where id = $1`, [id]))[0]!;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    c = new pg.Client({ connectionString: db.url });
    await c.connect();
    const country = async (code: string) => (await q(`select id from countries where code = $1`, [code]))[0]!.id as string;
    [gz, eg] = [await country('GZ'), await country('EG')];
    user = (await add('users', { email: 'cm@x.org', name_en: 'CM' })).id;
  });
  afterAll(async () => { await c?.end(); await db?.stop(); });
  beforeEach(() => { twilio = new FakeTwilio(); deleted = []; refuse = null; logs = []; });

  it('runs a deletion after its time and not a minute before, and logs counts only', async () => {
    const [early, due] = [await family(), await family({}, 'Zzsecret')];
    await ask(early, '1');
    const id = await ask(due, '-1');
    const key = await document(due);
    const r = await run();
    expect(r).toMatchObject({ erased: 1, blocked: 0, failed: 0, itemsDone: 1, itemsLeft: 0 });
    expect(await nameOf(early)).toBe('Someone');
    expect(await nameOf(due)).toBe('Removed');
    expect(deleted).toEqual([key]);
    expect(await erasure(id)).toEqual({ status: 'done', erased: true });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toMatch(/Zzsecret|documents\/|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect((await run()).erased).toBe(0);
  });

  it('a file that cannot be deleted is tried every night; after some nights the job fails, without naming the file', async () => {
    const h = await family();
    const id = await ask(h, '-1');
    refuse = await document(h);
    const other = await document(h);
    expect(await run()).toMatchObject({ erased: 1, itemsDone: 1, itemsLeft: 1 });
    expect(deleted).toEqual([other]);
    expect(await erasure(id)).toEqual({ status: 'finishing', erased: true });
    for (let n = 2; n < ERASURE_ATTEMPTS; n++) await run();
    const e = await run().then(() => null, (x: Error) => x);
    expect(e!.message).toMatch(/1 outside copies left/);
    expect(e!.message).not.toContain('documents/');
    refuse = null;
    expect(await run()).toMatchObject({ itemsDone: 1, itemsLeft: 0 });
    expect(await erasure(id)).toEqual({ status: 'done', erased: true });
  });

  it('one family that fails does not stop the others', async () => {
    const [bad, good] = [await family({}, 'Zzbad'), await family()];
    await ask(bad, '-2');
    await ask(good, '-1');
    await q(`create function app.t_fail() returns trigger language plpgsql as $$ begin if old.name_en = 'Zzbad' then raise exception 'no Zzbad'; end if; return new; end $$`);
    await q(`create trigger zz_fail before update on persons for each row execute function app.t_fail()`);
    try {
      await expect(run()).rejects.toThrow(/^deletion of personal data needs a look: 1 families failed, 0 outside copies left \(P0001\)$/);
    } finally {
      await q(`drop trigger zz_fail on persons`);
      await q(`drop function app.t_fail()`);
    }
    expect(await nameOf(good)).toBe('Removed');
    expect(await nameOf(bad)).toBe('Zzbad');
    expect((await run()).erased).toBe(1);
  });

  it('a Twilio record that another country\'s reply still uses stays until that one goes too', async () => {
    const [a, b] = [await family(), await family({ country_id: eg })];
    for (const [h, country_id] of [[a, gz], [b, eg]]) await add('inbound_messages', { sid: 'SMshared', country_id, channel: 'sms', from_e164: '+970599555001', body: 'x', household_id: h });
    const id = await ask(a, '-1');
    await run();
    expect(twilio.messagesDeleted).toEqual([]);
    expect(await erasure(id)).toEqual({ status: 'done', erased: true });
    await add('erasures', { country_id: eg, household_id: b, reason: 'left', requested_by: user, run_after: new Date(Date.now() - 1000) });
    await run();
    expect(twilio.messagesDeleted).toEqual(['SMshared']);
  });

  describe('by age: one day before its limit it stays, one day after it goes', () => {
    const ago = (interval: string) => q(`select now() - $1::interval as t`, [interval]).then((r) => r[0]!.t as Date);

    it('old rejected applications: by the country\'s own setting, not when reopened, blocked or waiting for a decision', async () => {
      const denied = async (interval: string, country = gz) => {
        const h = await family({ status: 'denied', country_id: country });
        await add('review_items', { country_id: country, kind: 'application', household_id: h, status: 'done', decided_at: await ago(interval), decision: { decision: 'deny' } });
        return h;
      };
      const [stays, goes] = [await denied('12 months -1 day'), await denied('12 months 1 day')];
      const reopened = await denied('13 months');
      await q(`update households set status = 'pending_review' where id = $1`, [reopened]);
      const again = await denied('13 months');
      await add('review_items', { country_id: gz, kind: 'application', household_id: again });
      const listed = await denied('13 months');
      const programId = (await add('programs', { code: 'NGT', name_ar: 'y', name_en: 'P' })).id;
      const place = (await add('locations', { country_id: gz, name: 'Hall', address: 'S1', map_url: 'https://maps.google.com/?q=1' })).id;
      const d = await add('distributions', { country_id: gz, ref_code: 'NGT-1', program_id: programId, title: 'D', date: '2031-01-01', location_id: place, fund_rule: 'zakat_and_sadaqah', currency: 'USD' });
      await add('distribution_recipients', { country_id: gz, distribution_id: d.id, household_id: listed });
      await q(`update countries set settings = settings || '{"purgeDeniedMonths": 6}' where id = $1`, [eg]);
      const [egStays, egGoes] = [await denied('6 months -1 day', eg), await denied('6 months 1 day', eg)];
      const r = await run();
      expect(r.purged.rejected).toBe(2);
      expect(r.erased).toBe(2);
      for (const h of [stays, reopened, again, listed, egStays]) expect(await nameOf(h)).toBe('Someone');
      for (const h of [goes, egGoes]) expect(await nameOf(h)).toBe('Removed');
    });

    it('staff drafts', async () => {
      const draft = async (interval: string, status = 'draft') => {
        const s = await add('intake_submissions', { country_id: gz, payload: { a: 1 }, status, ...(status === 'draft' ? {} : { submitted_at: new Date() }) });
        await q(`alter table intake_submissions disable trigger user`);
        await q(`update intake_submissions set updated_at = $2 where id = $1`, [s.id, await ago(interval)]);
        await q(`alter table intake_submissions enable trigger user`);
        return s.id as string;
      };
      const [stays, goes, submitted] = [await draft('89 days'), await draft('91 days'), await draft('91 days', 'submitted')];
      expect((await run()).purged.drafts).toBe(1);
      const left = (await q(`select id from intake_submissions`)).map((x) => x.id);
      expect(left).toEqual(expect.arrayContaining([stays, submitted]));
      expect(left).not.toContain(goes);
    });

    it('import rows, 90 days after their file last changed', async () => {
      const batch = async (interval: string) => {
        const b = await add('import_batches', { country_id: gz, file_name: 'f.xlsx', sha256: randomBytes(32).toString('hex'), mapping: {}, row_count: 1 });
        await add('import_rows', { country_id: gz, batch_id: b.id, row_number: 1, household_key: 'k', raw: { a: 1 }, status: 'ok', person_id: (await q(`select gen_random_uuid() as id`))[0]!.id });
        await q(`alter table import_batches disable trigger user`);
        await q(`update import_batches set updated_at = $2 where id = $1`, [b.id, await ago(interval)]);
        await q(`alter table import_batches enable trigger user`);
        return b.id as string;
      };
      const [stays, goes] = [await batch('89 days'), await batch('91 days')];
      expect((await run()).purged.importRows).toBe(1);
      expect(await q(`select batch_id from import_rows where batch_id = any ($1)`, [[stays, goes]])).toEqual([{ batch_id: stays }]);
    });

    it('invitations that led nowhere lose their name and contact, with their messages; one that led to a family does not', async () => {
      let n = 0;
      const invite = async (interval: string, status: string, over: Record<string, unknown> = {}) => {
        const phone = await add('phone_numbers', { e164: `+97059955510${++n}` });
        const i = await add('invitations', { country_id: gz, name: 'Guest', phone_number_id: phone.id, language: 'ar', token_hash: randomBytes(32), status, expires_at: await ago(interval), sent_by: user, ...(status === 'cancelled' ? { cancel_reason: 'moved away' } : {}), ...over });
        return { id: i.id as string, phone: phone.id as string };
      };
      const [stays, goes, cancelled, submitted] = [await invite('89 days', 'expired'), await invite('91 days', 'expired'), await invite('91 days', 'cancelled'), await invite('91 days', 'submitted', { household_ids: [await family()] })];
      expect((await run()).purged.invitations).toBe(2);
      const names = Object.fromEntries((await q(`select id, name, cancel_reason from invitations`)).map((x) => [x.id, x.name]));
      expect([stays, goes, cancelled, submitted].map((x) => names[x.id])).toEqual(['Guest', '-', '-', 'Guest']);
      expect((await q(`select cancel_reason from invitations where id = $1`, [cancelled.id]))[0]!.cancel_reason).toBe('-');
      expect((await q(`select id from phone_numbers where id = any ($1)`, [[stays.phone, goes.phone, cancelled.phone, submitted.phone]])).map((x) => x.id).sort()).toEqual([stays.phone, submitted.phone].sort());
      expect((await run()).purged.invitations).toBe(0);
    });

    it('replies from numbers nobody knows, at Twilio too', async () => {
      const reply = async (interval: string, sid: string, over: Record<string, unknown> = {}) => add('inbound_messages', { sid, country_id: null, channel: 'sms', from_e164: '+970599555900', body: 'x', received_at: await ago(interval), ...over });
      await reply('89 days', 'SMstays');
      const goes = await reply('91 days', 'SMgoes');
      await add('inbound_media', { inbound_id: goes.id, n: 0, s3_key: 'inbound/9/0', content_type: 'image/jpeg', size_bytes: 3 });
      await reply('91 days', 'SMknown', { country_id: gz, household_id: await family() });
      expect((await run()).purged.replies).toBe(1);
      expect((await q(`select sid from inbound_messages where sid = any ($1) order by 1`, [['SMstays', 'SMgoes', 'SMknown']])).map((x) => x.sid)).toEqual(['SMknown', 'SMstays']);
      expect(twilio.messagesDeleted).toEqual(['SMgoes']);
      expect(deleted).toEqual(['inbound/9/0']);
    });
  });
});

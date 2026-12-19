import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { FakeTwilio, type ActiveConfig } from '@bms/messaging';
import { fallbackCheck, type FallbackDeps } from './fallback-check';

const cfg: ActiveConfig = {
  configVersion: 1, accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret', authToken: 'token',
  turnstileSiteKey: null, turnstileSecret: null, globalPaused: false,
};
const hoursAgo = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();

describe('fallback-check job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let seq = 0;
  let twilio: FakeTwilio;
  let enqueued: string[];
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const run = (over: Partial<FallbackDeps> = {}) =>
    fallbackCheck({ db, config: { current: async () => cfg }, twilio, enqueue: async (id) => void enqueued.push(id), log: () => undefined, ...over });
  const row = async (id: string) => (await admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const fallbacks = (id: string) => admin<Record<string, any>>(`select * from outbox_messages where fallback_of = $1`, [id]); // eslint-disable-line @typescript-eslint/no-explicit-any

  /** A household with one number; consent for application_updates on `channels`. */
  const family = async (channels = '{whatsapp,sms}') => {
    seq += 1;
    const hh = (await admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `GZ-F${seq}`]))[0]!.id;
    const person = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Amal','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97056${String(seq).padStart(7, '0')}`]))[0]!.id;
    await admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, person, phone]);
    await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates}',$4,'staff_recorded')`, [gz, person, phone, channels]);
    return { hh, person, phone };
  };
  type Fam = Awaited<ReturnType<typeof family>>;
  const whatsapp = async (f: Fam, status: string, o: { sentHoursAgo?: number; sid?: string | null } = {}) =>
    (await admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, provider_id, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, sent_at)
       values ($1,'whatsapp','household','application_received','{"linkRef":"digital:11111111-1111-4111-8111-111111111111"}'::jsonb,$2,$3,'application_received',$4,'ar','phone',$5,$6,$7,$8) returning id`,
      [`k:${randomUUID()}`, status, o.sid === undefined ? `SM${randomUUID().replace(/-/g, '')}` : o.sid, gz, f.phone, f.hh, f.person, o.sentHoursAgo === undefined ? null : hoursAgo(o.sentHoursAgo)]))[0]!.id;
  const remote = (sid: string, status: string) =>
    twilio.messages.set(sid, { sid, status, price: null, priceUnit: null, errorCode: null, dateCreated: new Date(), to: '+970', from: '+970', contentSid: 'HXok' });

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
  });
  afterAll(async () => {
    await db?.destroy();
    await tdb?.stop();
  });
  beforeEach(async () => {
    twilio = new FakeTwilio();
    enqueued = [];
    // earlier tests' rows are no candidates
    await admin(`update outbox_messages set status = 'suppressed', suppress_reason = 'test' where status in ('failed','undelivered','accepted','sent') and recipient_kind = 'household'`);
    await admin(`update countries set settings = settings - 'fallbackHours' where id = $1`, [gz]);
  });

  it('fallback creates one SMS row with fallback key; a second run creates none', async () => {
    const f = await family();
    const id = await whatsapp(f, 'undelivered', { sentHoursAgo: 1 });
    expect(await run()).toMatchObject({ created: 1 });
    const [sms] = await fallbacks(id);
    expect(sms).toMatchObject({
      idempotency_key: `fallback:${id}:sms`, channel: 'sms', status: 'queued', fallback_of: id, purpose: 'application_received', recipient_kind: 'household',
      household_id: f.hh, person_id: f.person, phone_number_id: f.phone, contact_kind: 'phone', language: 'ar', country_id: gz,
    });
    expect(sms!.vars).toEqual({ linkRef: 'digital:11111111-1111-4111-8111-111111111111' });
    expect(enqueued).toEqual([sms!.id]);
    expect(await run()).toMatchObject({ created: 0 });
    expect(await fallbacks(id)).toHaveLength(1);
    expect(enqueued).toHaveLength(1);
  });

  it('a failed WhatsApp message falls back at once; one still on its way waits for the window', async () => {
    const f = await family();
    const failed = await whatsapp(f, 'failed', { sentHoursAgo: 0.1 });
    const young = await whatsapp(f, 'sent', { sentHoursAgo: 2 });
    await run();
    expect(await fallbacks(failed)).toHaveLength(1);
    expect(await fallbacks(young)).toHaveLength(0);
  });

  it('not delivered after fallbackHours: Twilio is asked first; delivered means no SMS (and the row catches up), still sent means SMS', async () => {
    const f = await family();
    const late = await whatsapp(f, 'sent', { sentHoursAgo: 7 });
    const lateDelivered = await whatsapp(f, 'sent', { sentHoursAgo: 8 });
    const lateFailed = await whatsapp(f, 'accepted', { sentHoursAgo: 9 });
    remote((await row(late)).provider_id, 'sent');
    remote((await row(lateDelivered)).provider_id, 'delivered');
    remote((await row(lateFailed)).provider_id, 'undelivered');
    expect(await run()).toMatchObject({ created: 2, checked: 3 });
    expect(await fallbacks(late)).toHaveLength(1);
    expect(await fallbacks(lateDelivered)).toHaveLength(0);
    expect(await row(lateDelivered)).toMatchObject({ status: 'delivered' });
    expect(await fallbacks(lateFailed)).toHaveLength(1);
    expect(await row(lateFailed)).toMatchObject({ status: 'undelivered' });
  });

  it("the country's fallbackHours decides the window", async () => {
    await admin(`update countries set settings = settings || '{"fallbackHours": 1}'::jsonb where id = $1`, [gz]);
    const f = await family();
    const id = await whatsapp(f, 'sent', { sentHoursAgo: 2 });
    remote((await row(id)).provider_id, 'sent');
    await run();
    expect(await fallbacks(id)).toHaveLength(1);
  });

  it('a Twilio lookup that fails creates nothing now and is tried again next run', async () => {
    const f = await family();
    const id = await whatsapp(f, 'sent', { sentHoursAgo: 7 }); // Twilio does not know the SID: fetch throws
    expect(await run()).toMatchObject({ created: 0, skipped: 1 });
    expect(await fallbacks(id)).toHaveLength(0);
    remote((await row(id)).provider_id, 'sent');
    expect(await run()).toMatchObject({ created: 1 });
  });

  it('no SMS consent -> no fallback; SMS consent withdrawn or only for whatsapp counts the same', async () => {
    const onlyWa = await family('{whatsapp}');
    const a = await whatsapp(onlyWa, 'failed', { sentHoursAgo: 1 });
    const withdrawn = await family();
    await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{sms}','staff_withdrawal')`, [gz, withdrawn.person, withdrawn.phone]);
    const b = await whatsapp(withdrawn, 'failed', { sentHoursAgo: 1 });
    expect(await run()).toMatchObject({ created: 0, skipped: 2 });
    expect(await fallbacks(a)).toHaveLength(0);
    expect(await fallbacks(b)).toHaveLength(0);
  });

  it('an unknown outcome (awaiting_investigation, processing, queued) is never a candidate', async () => {
    const f = await family();
    const ids = [await whatsapp(f, 'awaiting_investigation', { sid: null }), await whatsapp(f, 'processing', { sid: null }), await whatsapp(f, 'queued', { sid: null })];
    expect(await run()).toMatchObject({ created: 0 });
    for (const id of ids) expect(await fallbacks(id)).toHaveLength(0);
  });

  it('a row reconcile closed as never_sent (or that had an unknown outcome) gets no fallback; a genuine Twilio failure still does', async () => {
    const f = await family();
    const never = await whatsapp(f, 'failed', { sid: null });
    await admin(`update outbox_messages set last_error = 'never_sent' where id = $1`, [never]);
    const unknown = await whatsapp(f, 'failed', { sentHoursAgo: 1 });
    await admin(`update outbox_messages set last_error = 'unknown_outcome' where id = $1`, [unknown]);
    const real = await whatsapp(f, 'undelivered', { sentHoursAgo: 1 });
    await admin(`update outbox_messages set last_error = 'twilio_error_30003' where id = $1`, [real]);
    expect(await run()).toMatchObject({ created: 1 });
    expect(await fallbacks(never)).toHaveLength(0);
    expect(await fallbacks(unknown)).toHaveLength(0);
    expect(await fallbacks(real)).toHaveLength(1);
  });

  it('a row that was once awaiting_investigation never falls back, even after its SID arrives and a failure callback overwrites last_error', async () => {
    const f = await family();
    const id = await whatsapp(f, 'awaiting_investigation', { sid: null });
    await admin(`update outbox_messages set provider_id = 'SMunk' || replace(gen_random_uuid()::text, '-', ''), status = 'sent' where id = $1`, [id]);
    await admin(`select app.apply_message_status($1::uuid, provider_id, 'undelivered', '30003') from outbox_messages where id = $1`, [id]);
    expect(await row(id)).toMatchObject({ status: 'undelivered', last_error: 'twilio_error_30003', outcome_unknown: true });
    await run();
    expect(await fallbacks(id)).toHaveLength(0);
  });

  it('staff who already sent it again or on another channel are not second-guessed', async () => {
    const f = await family();
    const a = await whatsapp(f, 'failed', { sentHoursAgo: 1 });
    const b = await whatsapp(f, 'undelivered', { sentHoursAgo: 1 });
    for (const key of [`manual:${a}:${randomUUID()}`, `channel:${b}:sms`]) {
      await admin(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
        values ($1,'sms','household','application_received','{}'::jsonb,'queued','application_received',$2,'ar','phone',$3,$4,$5)`, [key, gz, f.phone, f.hh, f.person]);
    }
    expect(await run()).toMatchObject({ created: 0 });
  });

  it('a message older than a week is left alone, and an SMS (or a fallback itself) never falls back again', async () => {
    const f = await family();
    const old = await whatsapp(f, 'failed', { sentHoursAgo: 1 });
    await admin(`update outbox_messages set created_at = now() - interval '8 days' where id = $1`, [old]);
    const fresh = await whatsapp(f, 'failed', { sentHoursAgo: 1 });
    await run();
    expect(await fallbacks(old)).toHaveLength(0);
    const [sms] = await fallbacks(fresh);
    await admin(`update outbox_messages set status = 'failed' where id = $1`, [sms!.id]);
    await run();
    expect(await admin(`select 1 from outbox_messages where fallback_of = $1`, [sms!.id])).toHaveLength(0);
    expect(await fallbacks(fresh)).toHaveLength(1);
  });

  it('a lost hand-over to the queue does not lose the row (the dispatcher takes queued rows)', async () => {
    const f = await family();
    const id = await whatsapp(f, 'failed', { sentHoursAgo: 1 });
    await run({ enqueue: () => Promise.reject(new Error('boss down')) });
    expect((await fallbacks(id))[0]).toMatchObject({ status: 'queued', not_before: null });
  });
});

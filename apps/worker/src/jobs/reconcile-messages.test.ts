import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { FakeTwilio, type ActiveConfig } from '@bms/messaging';
import { fallbackCheck } from './fallback-check';
import { AMBIGUOUS, reconcileMessages, type ReconcileDeps } from './reconcile-messages';

const cfg: ActiveConfig = {
  configVersion: 1, accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret', authToken: 'token',
  turnstileSiteKey: null, turnstileSecret: null, globalPaused: false,
};
const WA_FROM = '+970590000001';
const mins = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();

describe('reconcile-messages job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let seq = 0;
  let twilio: FakeTwilio;
  let logs: Array<Record<string, unknown>>;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const deps = (): ReconcileDeps => ({ db, config: { current: async () => cfg }, twilio, log: (l) => void logs.push(l) });
  const reconcile = () => reconcileMessages(deps());
  const row = async (id: string) => (await admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const reviewItems = async (hh: string) => (await admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem' and status = 'open'`, [hh])).length;
  const budget = async () => (await admin<{ reserved: string; spent: string }>(`select reserved_micros::text reserved, spent_micros::text spent from messaging_budget_months where country_id = $1`, [gz]))[0];

  const family = async (sharedWith?: { phone: string; e164: string }) => {
    seq += 1;
    const hh = (await admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `GZ-R${seq}`]))[0]!.id;
    const person = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Amal','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const e164 = sharedWith?.e164 ?? `+97057${String(seq).padStart(7, '0')}`;
    const phone = sharedWith?.phone ?? (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, person, phone]);
    await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates}','{whatsapp,sms}','staff_recorded')`, [gz, person, phone]);
    return { hh, person, phone, e164 };
  };
  type Fam = Awaited<ReturnType<typeof family>>;
  const message = async (f: Fam, o: { status: string; sid?: string | null; sentAgo?: number; claimedAgo?: number; est?: number | null; channel?: string } = { status: 'accepted' }) =>
    (await admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, provider_id, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id,
                                    sent_at, claimed_at, est_cost_micros, updated_at)
       values ($1,$2,'household','application_received','{}'::jsonb,$3,$4,'application_received',$5,'ar','phone',$6,$7,$8,$9,$10,$11,$12) returning id`,
      [`k:${randomUUID()}`, o.channel ?? 'whatsapp', o.status, o.sid === undefined ? null : o.sid, gz, f.phone, f.hh, f.person,
        o.sentAgo === undefined ? null : mins(o.sentAgo), mins(o.claimedAgo ?? o.sentAgo ?? 0), o.est ?? null, mins(o.sentAgo ?? o.claimedAgo ?? 0)]))[0]!.id;
  /** What Twilio holds for a message. */
  const remote = (sid: string, f: Fam, o: { status?: string; price?: string | null; unit?: string | null; agoMin?: number; contentSid?: string | undefined; from?: string } = {}) => {
    twilio.messages.set(sid, { sid, status: o.status ?? 'delivered', price: o.price ?? null, priceUnit: o.unit ?? null, errorCode: null, dateCreated: new Date(Date.now() - (o.agoMin ?? 40) * 60_000), to: f.e164, from: o.from ?? WA_FROM, contentSid: 'contentSid' in o ? o.contentSid : 'HXok' });
  };

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    await admin(`insert into twilio_senders (sid, kind, address) values ('XEwa','whatsapp',$1), ('PNsms','sms_number','+970590000002')`, [WA_FROM]);
    await admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','recv','ar','{}','approved')`);
    await admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa','PNsms')`, [gz]);
    await admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'application_received','ar','HXok')`, [gz]);
  });
  afterAll(async () => {
    await db?.destroy();
    await tdb?.stop();
  });
  beforeEach(async () => {
    twilio = new FakeTwilio();
    logs = [];
    await admin(`delete from outbox_messages where fallback_of is not null`);
    // earlier tests' rows must not be looked at again
    await admin(`update outbox_messages set status = 'suppressed', suppress_reason = 'test' where status in ('accepted','sent','awaiting_investigation','processing','queued')`);
    await admin(`update outbox_messages set est_cost_micros = null where est_cost_micros is not null and reconciled_at is null`);
    await admin(`delete from messaging_budget_months`);
  });

  it('a message with a SID not final after 30 minutes is fetched and takes the status; a younger one is left alone', async () => {
    const f = await family();
    const old = await message(f, { status: 'sent', sid: 'SM' + '1'.repeat(32), sentAgo: 40 });
    const young = await message(f, { status: 'sent', sid: 'SM' + '2'.repeat(32), sentAgo: 10 });
    remote('SM' + '1'.repeat(32), f, { status: 'delivered' });
    remote('SM' + '2'.repeat(32), f, { status: 'delivered' });
    expect(await reconcile()).toMatchObject({ polled: 1 });
    expect(await row(old)).toMatchObject({ status: 'delivered' });
    expect(await row(young)).toMatchObject({ status: 'sent' });
    expect(await reconcile()).toMatchObject({ polled: 0 }); // delivered is final
    expect((await admin(`select 1 from outbox_callbacks where sid = $1`, ['SM' + '1'.repeat(32)])).length).toBe(1);
  });

  it('a status Twilio reports that a callback already recorded is absorbed: one row per (SID, status)', async () => {
    const f = await family();
    const sid = 'SM' + '3'.repeat(32);
    const id = await message(f, { status: 'sent', sid, sentAgo: 45 });
    await admin(`insert into outbox_callbacks (sid, status) values ($1, 'sent')`, [sid]);
    remote(sid, f, { status: 'sent' });
    await reconcile();
    expect(await row(id)).toMatchObject({ status: 'sent' });
    remote(sid, f, { status: 'delivered' });
    await reconcile();
    expect(await row(id)).toMatchObject({ status: 'delivered' });
    expect((await admin<{ status: string }>(`select status from outbox_callbacks where sid = $1 order by status`, [sid])).map((r) => r.status)).toEqual(['delivered', 'sent']);
  });

  it('Twilio canceled is final like failed; a row whose sender or template is gone is skipped with a logged reason', async () => {
    const f = await family();
    const sid = 'SM' + '0a'.repeat(16);
    const id = await message(f, { status: 'sent', sid, sentAgo: 40 });
    remote(sid, f, { status: 'canceled' });
    await reconcile();
    expect(await row(id)).toMatchObject({ status: 'failed' });
    await admin(`update twilio_templates set whatsapp_state = 'pending' where content_sid = 'HXok'`);
    const lost = await message(f, { status: 'awaiting_investigation', claimedAgo: 45 });
    await reconcile();
    await admin(`update twilio_templates set whatsapp_state = 'approved' where content_sid = 'HXok'`);
    expect(await row(lost)).toMatchObject({ status: 'awaiting_investigation' });
    expect(logs).toContainEqual({ metric: 'messaging_reconcile_skipped', reason: 'template_not_approved' });
  });

  it('awaiting_investigation with no SID: exactly one Twilio message with our Content SID -> the row takes its SID and status', async () => {
    const f = await family();
    const id = await message(f, { status: 'awaiting_investigation', claimedAgo: 12, est: 5000 });
    remote('SM' + '4'.repeat(32), f, { status: 'sent', agoMin: 12 });
    remote('SM' + '5'.repeat(32), f, { status: 'sent', agoMin: 12, contentSid: 'HXother' }); // someone else's template: not ours
    expect(await reconcile()).toMatchObject({ attached: 1, ambiguous: 0, neverSent: 0 });
    expect(await row(id)).toMatchObject({ status: 'sent', provider_id: 'SM' + '4'.repeat(32) });
    expect(twilio.sent).toHaveLength(0); // nothing was sent
  });

  it('a SID that already belongs to another row is not a candidate', async () => {
    const f = await family();
    const id = await message(f, { status: 'awaiting_investigation', claimedAgo: 12 });
    await message(f, { status: 'delivered', sid: 'SM' + '6'.repeat(32), sentAgo: 12 });
    remote('SM' + '6'.repeat(32), f, { agoMin: 12 });
    remote('SM' + '7'.repeat(32), f, { status: 'sent', agoMin: 12 });
    await reconcile();
    expect(await row(id)).toMatchObject({ provider_id: 'SM' + '7'.repeat(32) });
  });

  it('no message in Twilio: waits until 30 minutes after the claim, then failed never_sent and the reservation goes back', async () => {
    const f = await family();
    const waiting = await message(f, { status: 'awaiting_investigation', claimedAgo: 20 });
    const gone = await message(f, { status: 'awaiting_investigation', claimedAgo: 45, est: 4000 });
    await admin(`insert into messaging_budget_months (country_id, month, reserved_micros) values ($1, date_trunc('month', now())::date, 4000)`, [gz]);
    expect(await reconcile()).toMatchObject({ neverSent: 1, attached: 0 });
    expect(await row(waiting)).toMatchObject({ status: 'awaiting_investigation', last_error: null });
    expect(await row(gone)).toMatchObject({ status: 'failed', last_error: 'never_sent', provider_id: null });
    expect(await budget()).toEqual({ reserved: '0', spent: '0' });
    expect((await row(gone)).reconciled_at).not.toBeNull();
  });

  it('Review Focus #2: two candidate messages -> stays awaiting_investigation: no resend, no SMS fallback, one Needs review item', async () => {
    const f = await family();
    const id = await message(f, { status: 'awaiting_investigation', claimedAgo: 12 });
    remote('SM' + '8'.repeat(32), f, { status: 'sent', agoMin: 11 });
    remote('SM' + '9'.repeat(32), f, { status: 'sent', agoMin: 13 });
    expect(await reconcile()).toMatchObject({ ambiguous: 1, attached: 0, neverSent: 0 });
    expect(await row(id)).toMatchObject({ status: 'awaiting_investigation', provider_id: null, last_error: AMBIGUOUS });
    expect(await reviewItems(f.hh)).toBe(1);
    // a second run, and a long wait: nothing changes and no second item
    await admin(`update outbox_messages set claimed_at = now() - interval '3 hours' where id = $1`, [id]);
    expect(await reconcile()).toMatchObject({ ambiguous: 0, neverSent: 0, attached: 0 });
    expect(await reviewItems(f.hh)).toBe(1);
    // the SMS fallback does not touch it, and nothing was sent
    await fallbackCheck({ db, config: { current: async () => cfg }, twilio, enqueue: async () => undefined, log: () => undefined });
    expect(await admin(`select 1 from outbox_messages where fallback_of = $1 or idempotency_key like $2`, [id, `%${id}%`])).toHaveLength(0);
    expect(twilio.sent).toHaveLength(0);
    expect(await row(id)).toMatchObject({ status: 'awaiting_investigation' });
  });

  it('one Twilio message but two rows of the same number and time that could own it -> both ambiguous', async () => {
    const f = await family();
    const a = await message(f, { status: 'awaiting_investigation', claimedAgo: 12 });
    const b = await message(f, { status: 'awaiting_investigation', claimedAgo: 11 });
    remote('SM' + 'a'.repeat(32), f, { status: 'sent', agoMin: 11 });
    expect(await reconcile()).toMatchObject({ ambiguous: 2, attached: 0 });
    for (const id of [a, b]) expect(await row(id)).toMatchObject({ status: 'awaiting_investigation', provider_id: null });
    expect(await reviewItems(f.hh)).toBe(1); // one open item per household
  });

  it('the final price moves the reservation to spent once', async () => {
    const f = await family();
    const sid = 'SM' + 'b'.repeat(32);
    const id = await message(f, { status: 'delivered', sid, sentAgo: 60, est: 8000 });
    await admin(`insert into messaging_budget_months (country_id, month, reserved_micros) values ($1, date_trunc('month', now())::date, 8000)`, [gz]);
    remote(sid, f, { status: 'delivered', price: '-0.0075', unit: 'USD' });
    expect(await reconcile()).toMatchObject({ settled: 1 });
    expect(await row(id)).toMatchObject({ cost_micros: '7500' });
    expect((await row(id)).reconciled_at).not.toBeNull();
    expect(await budget()).toEqual({ reserved: '0', spent: '7500' });
    expect(await reconcile()).toMatchObject({ settled: 0 });
    expect(await budget()).toEqual({ reserved: '0', spent: '7500' });
  });

  it('no price yet: waits; after 24 h a failed message costs nothing and a delivered one is charged the estimate; a price in another currency is never guessed', async () => {
    const f = await family();
    const sid = (c: string): string => 'SM' + c.repeat(32);
    const fresh = await message(f, { status: 'delivered', sid: sid('c'), sentAgo: 60, est: 1000 });
    const failed = await message(f, { status: 'failed', sid: sid('d'), sentAgo: 60, est: 2000 });
    const delivered = await message(f, { status: 'delivered', sid: sid('e'), sentAgo: 60, est: 3000 });
    const euro = await message(f, { status: 'delivered', sid: sid('f'), sentAgo: 60, est: 4000 });
    await admin(`insert into messaging_budget_months (country_id, month, reserved_micros) values ($1, date_trunc('month', now())::date, 10000)`, [gz]);
    for (const c of ['c', 'd', 'e']) remote(sid(c), f, { status: c === 'd' ? 'failed' : 'delivered' });
    remote(sid('f'), f, { status: 'delivered', price: '-0.01', unit: 'EUR' });
    await admin(`update outbox_messages set updated_at = now() - interval '25 hours' where id = any($1)`, [[failed, delivered, euro]]);
    expect(await reconcile()).toMatchObject({ settled: 2 });
    expect((await row(fresh)).reconciled_at).toBeNull();
    expect(await row(failed)).toMatchObject({ cost_micros: '0' });
    expect(await row(delivered)).toMatchObject({ cost_micros: '3000' });
    expect((await row(euro)).reconciled_at).toBeNull();
    expect(logs).toContainEqual({ metric: 'messaging_price_unit', unit: 'EUR' });
    expect(await budget()).toEqual({ reserved: '5000', spent: '3000' });
  });

  describe('staff free-text replies with an unclear result', () => {
    const TEXT = 'Sunday at 10';
    const reply = async (f: Fam, o: { claimedAgo: number; est?: number }) =>
      (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id,
                                      claimed_at, est_cost_micros, updated_at, body)
         values ($1,'whatsapp','household','free_text','{}'::jsonb,'awaiting_investigation',null,$2,'ar','phone',$3,$4,$5,$6,$7,$6,$8) returning id`,
        [`reply:${randomUUID()}`, gz, f.phone, f.hh, f.person, mins(o.claimedAgo), o.est ?? null, TEXT]))[0]!.id;
    const remoteText = (sid: string, f: Fam, body: string, agoMin: number) =>
      twilio.messages.set(sid, { sid, status: 'sent', price: null, priceUnit: null, errorCode: null, dateCreated: new Date(Date.now() - agoMin * 60_000), to: f.e164, from: WA_FROM, body });

    it('one Twilio message from the sender with no Content SID and the same text: attached', async () => {
      const f = await family();
      const id = await reply(f, { claimedAgo: 12 });
      remoteText('SM' + 'a1'.repeat(16), f, TEXT, 12);
      remoteText('SM' + 'a2'.repeat(16), f, 'another text', 12);
      remote('SM' + 'a3'.repeat(16), f, { status: 'sent', agoMin: 12 }); // a template message: not this reply
      expect(await reconcile()).toMatchObject({ attached: 1, ambiguous: 0 });
      expect(await row(id)).toMatchObject({ status: 'sent', provider_id: 'SM' + 'a1'.repeat(16) });
    });

    it('none past the window: failed never_sent and the reservation goes back', async () => {
      const f = await family();
      const id = await reply(f, { claimedAgo: 45, est: 3000 });
      await admin(`insert into messaging_budget_months (country_id, month, reserved_micros) values ($1, date_trunc('month', now())::date, 3000)`, [gz]);
      expect(await reconcile()).toMatchObject({ neverSent: 1 });
      expect(await row(id)).toMatchObject({ status: 'failed', last_error: 'never_sent' });
      expect(await budget()).toEqual({ reserved: '0', spent: '0' });
    });

    it('two candidates: ambiguous with a Needs review item', async () => {
      const f = await family();
      const id = await reply(f, { claimedAgo: 12 });
      remoteText('SM' + 'b1'.repeat(16), f, TEXT, 12);
      remoteText('SM' + 'b2'.repeat(16), f, TEXT, 11);
      expect(await reconcile()).toMatchObject({ ambiguous: 1 });
      expect(await row(id)).toMatchObject({ status: 'awaiting_investigation', last_error: 'ambiguous_candidates' });
      expect(await reviewItems(f.hh)).toBe(1);
    });
  });

  it('a template row behind more than a batch of rows that are skipped is still reconciled', async () => {
    const f = await family();
    // 120 older rows of a type with no template mapping: skipped (no_mapping) on every run
    for (let i = 0; i < 120; i++) await message(f, { status: 'awaiting_investigation', claimedAgo: 300 + i });
    await admin(`update outbox_messages set purpose = 'not_approved', template = 'not_approved' where status = 'awaiting_investigation'`);
    const g = await family();
    const id = await message(g, { status: 'awaiting_investigation', claimedAgo: 45 });
    await reconcile();
    expect(await row(id)).toMatchObject({ status: 'failed', last_error: 'never_sent' });
  });

  it('one row Twilio cannot answer for does not stop the others, and the log carries no number or SID', async () => {
    const f = await family();
    const lost = await message(f, { status: 'sent', sid: 'SM' + '0'.repeat(32), sentAgo: 40 }); // Twilio knows nothing of it
    const ok = await message(f, { status: 'sent', sid: 'SM' + '1'.repeat(31) + 'x', sentAgo: 41 });
    remote('SM' + '1'.repeat(31) + 'x', f, { status: 'delivered' });
    await reconcile();
    expect(await row(ok)).toMatchObject({ status: 'delivered' });
    expect(await row(lost)).toMatchObject({ status: 'sent' });
    const text = JSON.stringify(logs);
    expect(text).toContain('messaging_reconcile_error');
    for (const secret of [f.e164.slice(3), 'SM' + '0'.repeat(32)]) expect(text).not.toContain(secret);
  });
});

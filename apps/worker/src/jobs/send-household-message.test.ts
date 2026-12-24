import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { FakeTwilio, TwilioHttpError, type ActiveConfig } from '@bms/messaging';
import { linkResolver } from '../messaging/link';
import { buildVariables } from '../messaging/render';
import { dispatchDue, MAX_ATTEMPTS, sendHouseholdMessage, sweepStuckProcessing, TransientSendError, type SendHouseholdDeps } from './send-household-message';

const cfg = (over: Partial<ActiveConfig> = {}): ActiveConfig => ({
  configVersion: 1, accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret', authToken: 'token',
  turnstileSiteKey: null, turnstileSecret: null, globalPaused: false, ...over,
});

describe('send-household-message job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let seq = 0;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  let twilio: FakeTwilio;
  let logs: Array<Record<string, unknown>>;
  let config: ActiveConfig;
  let nowAt: Date;
  const deps = (over: Partial<SendHouseholdDeps> = {}): SendHouseholdDeps => ({
    db, config: { current: async () => config }, twilio, baseUrl: 'https://bms.example.org', log: (l) => void logs.push(l), now: () => nowAt, links, ...over,
  });
  /** Opens a sealed token by returning what the test stored as its "ciphertext" (the real opener is KMS; its format is tested in the API). */
  const opened: string[] = [];
  const links = linkResolver({ open: async (enc: Buffer, ctx: string) => { opened.push(ctx); return enc.toString('utf8'); } }, 'https://bms.example.org');
  const digital = async (f: Awaited<ReturnType<typeof family>>, token: string, revoked = false) =>
    (await admin<{ id: string }>(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, token_ciphertext, revoked_at, revoked_by, revoke_reason)
      values ($1,$2,'digital',sha256($3::bytea),(select id from users where is_system),$4,'head',$3::bytea,$5,$6,$7) returning id`,
      [gz, f.hh, token, f.person, revoked ? new Date() : null, revoked ? (await admin<{ id: string }>(`select id from users where is_system`))[0]!.id : null, revoked ? 'lost' : null]))[0]!.id;
  const send = (id: string, over: Partial<SendHouseholdDeps> = {}) => sendHouseholdMessage(deps(over), id);
  const state = async (id: string) => (await admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const budgetRow = async () => (await admin<{ reserved: string; spent: string }>(`select reserved_micros::text reserved, spent_micros::text spent from messaging_budget_months where country_id = $1`, [gz]))[0];

  /** A household with one person, one number and (unless `consent` is false) consent for application_updates on WhatsApp and SMS. */
  const family = async (o: { consent?: boolean; lang?: 'ar' | 'en' } = {}) => {
    const hh = (await admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff',$2,$3) returning id`, [gz, o.lang ?? 'ar', `GZ-${++seq}`]))[0]!.id;
    const person = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender) values ($1,$2,'head','Amal Saleh','أمل صالح','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const e164 = `+97059${String(seq).padStart(7, '0')}`;
    const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, person, phone]);
    if (o.consent !== false) {
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates}','{whatsapp,sms}','staff_recorded')`, [gz, person, phone]);
    }
    return { hh, person, phone, e164 };
  };
  const queued = async (f: Awaited<ReturnType<typeof family>>, o: { channel?: string; notBefore?: string | null; vars?: object; purpose?: string } = {}) =>
    (await admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, not_before)
       values ($1,$2,'household','application_received',$3::jsonb,'queued',$4,$5,'ar','phone',$6,$7,$8,$9) returning id`,
      [`k:${randomUUID()}`, o.channel ?? 'whatsapp', JSON.stringify(o.vars ?? {}), o.purpose ?? 'application_received', gz, f.phone, f.hh, f.person, o.notBefore ?? null]))[0]!.id;

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    await admin(`insert into twilio_senders (sid, kind, address) values ('XEwa','whatsapp','+970590000001'), ('PNsms','sms_number','+970590000002')`);
    await admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','recv','ar','{}','approved')`);
    await admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa','PNsms')`, [gz]);
    await admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'application_received','ar','HXok'), ($1,'invitation','ar','HXok')`, [gz]);
  });
  afterAll(async () => {
    await db?.destroy();
    await tdb?.stop();
  });
  beforeEach(async () => {
    twilio = new FakeTwilio();
    logs = [];
    config = cfg();
    nowAt = new Date('2026-12-17T10:00:00Z'); // 12:00 in Gaza
    await admin(`update messaging_config set global_paused = false, account_sid = 'AC${'a'.repeat(32)}', api_key_sid = 'SK${'b'.repeat(32)}', api_key_secret_version = 1, global_budget_micros = null where id = 1`);
    await admin(`update countries set settings = settings - 'quietStart' - 'quietEnd' - 'hourlyCap' - 'monthlyBudgetUsd' || '{"messagingPaused": false}'::jsonb where id = $1`, [gz]);
    await admin(`delete from messaging_budget_months`);
    await admin(`delete from messaging_prices`);
    await admin(`delete from messaging_type_settings`);
    await admin(`update twilio_templates set whatsapp_state = 'approved' where content_sid = 'HXok'`);
    // earlier tests' rows must not count against this one's hourly cap or be dispatched
    await admin(`update outbox_messages set claimed_at = null where claimed_at is not null`);
    await admin(`update outbox_messages set provider_id = null where provider_id is not null`); // each fake Twilio numbers its SIDs from 1
    await admin(`update outbox_messages set status = 'failed' where status = 'queued' and recipient_kind = 'household'`);
  });

  it('the fake Twilio receives exactly firstName, refCode, link, orgShortName, and the log carries no number or variable', async () => {
    const f = await family();
    const tokenId = await digital(f, 'tp1.SECRETTOKEN');
    const id = await queued(f, { vars: { linkRef: `digital:${tokenId}` } });
    expect(await send(id)).toBe('accepted');
    expect(twilio.sent).toHaveLength(1);
    expect(opened).toContain(`token:digital:${tokenId}`);
    const m = twilio.sent[0]!;
    expect(m).toMatchObject({ from: '+970590000001', to: f.e164, contentSid: 'HXok', channel: 'whatsapp', statusCallback: `https://bms.example.org/hooks/twilio/status?o=${id}` });
    expect(Object.keys(m.variables).sort()).toEqual(['firstName', 'link', 'orgShortName', 'refCode']);
    expect(m.variables).toEqual({ firstName: 'أمل', refCode: expect.stringMatching(/^GZ-\d+$/), link: 'https://bms.example.org/id#tp1.SECRETTOKEN', orgShortName: 'الركيزة الثالثة' });
    // the link was in memory for the call only: not in the row, the log, or the stored error
    const after = await state(id);
    expect(JSON.stringify(after)).not.toContain('tp1.');
    expect(JSON.stringify(logs)).not.toContain('tp1.');
    expect(await state(id)).toMatchObject({ status: 'accepted', provider_id: m.sid, attempts: 1 });
    const text = JSON.stringify(logs);
    expect(logs.filter((l) => l.metric === 'messaging_send')).toEqual([{ metric: 'messaging_send', status: 'accepted', channel: 'whatsapp', purpose: 'application_received' }]);
    for (const secret of [f.e164.slice(3), 'أمل', 'GZ-', 'bms.example.org']) expect(text).not.toContain(secret);
  });

  it('a second job for the same row sends nothing (the claim is once)', async () => {
    const id = await queued(await family());
    const results = await Promise.all([send(id), send(id), send(id)]);
    expect(results.filter((r) => r === 'accepted')).toHaveLength(1);
    expect(twilio.sent).toHaveLength(1);
    expect(await send(id)).toBe('skipped');
  });

  describe('pause', () => {
    it('global pause holds the row queued with hold_reason paused; unpausing and the dispatcher release it', async () => {
      const id = await queued(await family());
      config = cfg({ globalPaused: true });
      await admin(`update messaging_config set global_paused = true where id = 1`);
      expect(await send(id)).toBe('held');
      expect(await state(id)).toMatchObject({ status: 'queued', hold_reason: 'paused', attempts: 0, claimed_at: null });
      expect(twilio.sent).toHaveLength(0);
      const handed: string[] = [];
      expect(await dispatchDue(db, async (x) => void handed.push(x))).toBe(0); // still paused: not handed over

      config = cfg();
      await admin(`update messaging_config set global_paused = false where id = 1`);
      expect(await dispatchDue(db, async (x) => void handed.push(x))).toBe(1);
      expect(handed).toEqual([id]);
      expect(await send(id)).toBe('accepted');
      expect(await state(id)).toMatchObject({ status: 'accepted', hold_reason: null });
    });

    it('a country pause holds it too, and so does a missing Twilio set', async () => {
      const id = await queued(await family());
      await admin(`update countries set settings = settings || '{"messagingPaused": true}'::jsonb where id = $1`, [gz]);
      expect(await send(id)).toBe('held');
      await admin(`update countries set settings = settings || '{"messagingPaused": false}'::jsonb where id = $1`, [gz]);
      config = cfg({ apiKeySecret: null });
      expect(await send(id)).toBe('held');
      expect(twilio.sent).toHaveLength(0);
    });

    it.each(['whatsapp', 'sms'] as const)('a locked country holds a %s row like a pause, a row handed over before the lock too; unlocking releases it', async (channel) => {
      const id = await queued(await family(), { channel });
      const handed: string[] = [];
      await admin(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        expect(await dispatchDue(db, async (x) => void handed.push(x))).toBe(0);
        expect(await send(id)).toBe('held'); // its job was already in the queue when the country was locked
        expect(await state(id)).toMatchObject({ status: 'queued', hold_reason: 'paused', attempts: 0, claimed_at: null });
        expect(twilio.sent).toHaveLength(0);
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [gz]);
      }
      await admin(`update outbox_messages set not_before = null where id = $1`, [id]);
      expect(await dispatchDue(db, async (x) => void handed.push(x))).toBe(1);
      expect(handed).toEqual([id]);
      expect(await send(id)).toBe('accepted');
    });

    it('an SMS fallback held by the lock is not sent when its WhatsApp message was delivered meanwhile; an undelivered one still goes', async () => {
      const pair = async () => {
        const f = await family();
        const original = await queued(f);
        await admin(`update outbox_messages set status = 'sent', provider_id = $2, sent_at = now() - interval '7 hours' where id = $1`, [original, `SM${randomUUID()}`]);
        const sms = await queued(f, { channel: 'sms' });
        await admin(`update outbox_messages set idempotency_key = 'fallback:' || $2 || ':sms', fallback_of = $2::uuid where id = $1`, [sms, original]);
        return { original, sms };
      };
      const delivered = await pair();
      const lost = await pair();
      await admin(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        expect(await send(delivered.sms)).toBe('held');
        expect(await send(lost.sms)).toBe('held');
        await admin(`update outbox_messages set status = 'delivered' where id = $1`, [delivered.original]); // the phone came back online
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [gz]);
      }
      await admin(`update outbox_messages set not_before = null where id = any($1)`, [[delivered.sms, lost.sms]]);
      expect(await send(delivered.sms)).toBe('suppressed');
      expect(await state(delivered.sms)).toMatchObject({ suppress_reason: 'duplicate_recent' });
      expect(await send(lost.sms)).toBe('accepted');
      expect(twilio.sent).toHaveLength(1);
    });

    it('a lock on one country holds nothing in another', async () => {
      const id = await queued(await family());
      await admin(`update countries set locked_at = now() where code = 'EG'`);
      try {
        expect(await dispatchDue(db, async () => undefined)).toBe(1);
        expect(await send(id)).toBe('accepted');
      } finally {
        await admin(`update countries set locked_at = null where code = 'EG'`);
      }
    });

    it('consent withdrawn while the country was locked: after unlocking the row is suppressed, not sent', async () => {
      const f = await family();
      const id = await queued(f);
      await admin(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        expect(await send(id)).toBe('held');
        await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, evidence)
          values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp,sms}','stop_reply', null)`, [gz, f.person, f.phone]);
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [gz]);
      }
      await admin(`update outbox_messages set not_before = null where id = $1`, [id]);
      expect(await send(id)).toBe('suppressed');
      expect(await state(id)).toMatchObject({ suppress_reason: 'no_consent' });
      expect(twilio.sent).toHaveLength(0);
    });
  });

  describe('rechecks before sending', () => {
    it('a row queued before a withdrawal is suppressed at send time and Twilio is not called', async () => {
      const f = await family();
      const id = await queued(f);
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, evidence)
        values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp,sms}','stop_reply', null)`, [gz, f.person, f.phone]);
      expect(await send(id)).toBe('suppressed');
      expect(await state(id)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
      expect(twilio.sent).toHaveLength(0);
    });

    it('a disabled type is suppressed; a template that lost approval is suppressed with a Needs review item', async () => {
      const f = await family();
      const a = await queued(f);
      await admin(`insert into messaging_type_settings (country_id, purpose, enabled) values ($1,'application_received',false)`, [gz]);
      expect(await send(a)).toBe('suppressed');
      expect((await state(a)).suppress_reason).toBe('type_disabled');
      await admin(`delete from messaging_type_settings`);
      await admin(`update twilio_templates set whatsapp_state = 'rejected' where content_sid = 'HXok'`);
      const b = await queued(f);
      expect(await send(b)).toBe('suppressed');
      expect((await state(b)).suppress_reason).toBe('template_not_approved');
      expect(await admin(`select kind, status from review_items where household_id = $1`, [f.hh])).toEqual([{ kind: 'message_problem', status: 'open' }]);
      expect(twilio.sent).toHaveLength(0);
    });

    it('a 4c type switched off after queuing is suppressed type_disabled; with no setting row it is off by default (call 5)', async () => {
      const f = await family();
      await admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,'waiting_list',true,'immediate')`, [gz]);
      const a = await queued(f, { purpose: 'waiting_list' });
      await admin(`update messaging_type_settings set enabled = false where country_id = $1 and purpose = 'waiting_list'`, [gz]);
      expect(await send(a)).toBe('suppressed');
      expect((await state(a)).suppress_reason).toBe('type_disabled');
      await admin(`delete from messaging_type_settings`);
      const b = await queued(f, { purpose: 'not_approved' });
      expect(await send(b)).toBe('suppressed');
      expect((await state(b)).suppress_reason).toBe('type_disabled');
      expect(twilio.sent).toHaveLength(0);
    });

    it('quiet hours hold the row until 07:00 local and it is not counted as an attempt', async () => {
      const id = await queued(await family());
      nowAt = new Date('2026-12-17T20:30:00Z'); // 22:30 in Gaza
      expect(await send(id)).toBe('held');
      const s = await state(id);
      expect(s).toMatchObject({ status: 'queued', hold_reason: 'quiet_hours', attempts: 0 });
      expect(new Date(s.not_before).toISOString()).toBe('2026-12-18T05:00:00.000Z');
      expect(twilio.sent).toHaveLength(0);
    });

    it('the hourly cap holds the overflow until the next hour', async () => {
      await admin(`update countries set settings = settings || '{"hourlyCap": 2}'::jsonb where id = $1`, [gz]);
      const ids = [await queued(await family()), await queued(await family()), await queued(await family())];
      const out = [];
      for (const id of ids) out.push(await send(id));
      expect(out).toEqual(['accepted', 'accepted', 'held']);
      const third = await state(ids[2]!);
      expect(third).toMatchObject({ status: 'queued', hold_reason: 'hourly_cap', claimed_at: null });
      const next = new Date(third.not_before).getTime();
      expect(next).toBeGreaterThan(Date.now());
      expect(new Date(next).getUTCMinutes()).toBe(0);
      expect(next - Date.now()).toBeLessThanOrEqual(3_605_000);
      expect(twilio.sent).toHaveLength(2);
      // not due yet: a second job for it does nothing
      expect(await send(ids[2]!)).toBe('skipped');
    });

    it('a message that does not fit the budget is suppressed budget_exhausted, one that fits reserves its estimate', async () => {
      await admin(`insert into messaging_prices (country_id, channel, est_micros) values ($1,'whatsapp',40)`, [gz]);
      await admin(`update countries set settings = settings || '{"monthlyBudgetUsd": 0.000100}'::jsonb where id = $1`, [gz]); // 100 micro-dollars
      const [a, b, c] = [await queued(await family()), await queued(await family()), await queued(await family())]; // three families: the duplicate guard is per number
      expect(await send(a)).toBe('accepted');
      expect(await send(b)).toBe('accepted');
      expect(await budgetRow()).toMatchObject({ reserved: '80' });
      expect(await send(c)).toBe('suppressed');
      expect(await state(c)).toMatchObject({ status: 'suppressed', suppress_reason: 'budget_exhausted', est_cost_micros: null });
      expect(await state(a)).toMatchObject({ est_cost_micros: '40' });
      expect(twilio.sent).toHaveLength(2);
    });
  });

  describe('unknown outcomes are never resent', () => {
    it('worker crash after Twilio accepted but before the SID was saved -> after 10 min the row is awaiting_investigation and is not sent again', async () => {
      const f = await family();
      const id = await queued(f);
      // The crash: the call went out and the row was claimed, but the process died before the SID was written.
      await twilio.send({ accountSid: 'AC', apiKeySid: 'SK', apiKeySecret: 's' }, { from: '+970590000001', to: f.e164, contentSid: 'HXok', variables: {}, statusCallback: 'x', channel: 'whatsapp' });
      await admin(`update outbox_messages set status = 'processing', claimed_at = now() - interval '9 minutes', attempts = 1 where id = $1`, [id]);
      expect(await sweepStuckProcessing(db, (l) => void logs.push(l))).toBe(0); // not yet 10 minutes
      expect((await state(id)).status).toBe('processing');
      await admin(`update outbox_messages set claimed_at = now() - interval '11 minutes' where id = $1`, [id]);
      expect(await sweepStuckProcessing(db, (l) => void logs.push(l))).toBe(1);
      expect(await state(id)).toMatchObject({ status: 'awaiting_investigation', provider_id: null });
      expect(await send(id)).toBe('skipped');
      expect(await dispatchDue(db, async () => { throw new Error('must not be handed over'); })).toBe(0);
      expect(twilio.sent).toHaveLength(1); // only the one before the crash
    });

    it('a timeout from Twilio -> awaiting_investigation with the reservation kept; the retry does nothing', async () => {
      await admin(`insert into messaging_prices (country_id, channel, est_micros) values ($1,'whatsapp',25)`, [gz]);
      const id = await queued(await family());
      twilio.send = () => Promise.reject(new Error('socket hang up'));
      expect(await send(id)).toBe('awaiting_investigation');
      expect(await state(id)).toMatchObject({ status: 'awaiting_investigation', last_error: 'unknown_outcome' });
      expect(await budgetRow()).toMatchObject({ reserved: '25' });
      twilio = new FakeTwilio();
      expect(await send(id)).toBe('skipped');
      expect(twilio.sent).toHaveLength(0);
    });
  });

  describe('refusals from Twilio', () => {
    it('429 or 503 is transient: the reservation is returned, the job fails for pg-boss to retry, and after the last attempt the row fails', async () => {
      await admin(`insert into messaging_prices (country_id, channel, est_micros) values ($1,'whatsapp',25)`, [gz]);
      const id = await queued(await family());
      twilio.send = () => Promise.reject(new TwilioHttpError(429, 'https://api.twilio.com/x'));
      await expect(send(id)).rejects.toBeInstanceOf(TransientSendError);
      expect(await state(id)).toMatchObject({ status: 'queued', hold_reason: 'retry', attempts: 1, claimed_at: null });
      for (let attempt = 2; attempt < MAX_ATTEMPTS; attempt++) {
        await admin(`update outbox_messages set not_before = now() where id = $1`, [id]);
        await expect(send(id)).rejects.toBeInstanceOf(TransientSendError);
      }
      await admin(`update outbox_messages set not_before = now() where id = $1`, [id]);
      expect(await send(id)).toBe('failed');
      expect(await state(id)).toMatchObject({ status: 'failed', last_error: 'twilio_429_retries_exhausted', attempts: MAX_ATTEMPTS });
    });

    it('a 4xx is final: failed, reservation returned, never retried', async () => {
      const id = await queued(await family());
      twilio.send = () => Promise.reject(new TwilioHttpError(400, 'https://api.twilio.com/x'));
      expect(await send(id)).toBe('failed');
      expect(await state(id)).toMatchObject({ status: 'failed', last_error: 'twilio_400' });
    });
  });

  describe('other row shapes', () => {
    it('an invitation row sends on the consent stored on the invitation, and is suppressed once the invitation is cancelled', async () => {
      const inv = async (e164 = '+970591111111') => {
        const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
        const id = (await admin<{ id: string }>(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'Fam',$2,'ar',$3,now() + interval '30 days') returning id`, [gz, phone, randomBytes(32)]))[0]!.id;
        await admin(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version) values ($1,'{invitation}','{whatsapp}','invitation_only','v1')`, [id]);
        await admin(`update invitations set token_ciphertext = $2::bytea where id = $1`, [id, 'tp1.INVITETOKEN']);
        return (await admin<{ id: string }>(
          `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, invitation_id)
           values ($1,'whatsapp','household','invitation',$5::jsonb,'queued','invitation',$2,'ar','phone',$3,$4) returning id`, [`k:${randomUUID()}`, gz, phone, id, JSON.stringify({ linkRef: `invitation:${id}` })]))[0]!.id;
      };
      const ok = await inv();
      expect(await send(ok)).toBe('accepted');
      expect(twilio.sent[0]).toMatchObject({ to: '+970591111111', variables: { firstName: '', refCode: '', link: 'https://bms.example.org/apply/i#tp1.INVITETOKEN' } });

      const closed = await inv('+970591111112');
      await admin(`update invitations set status = 'cancelled', cancel_reason = 'mistake' where id = (select invitation_id from outbox_messages where id = $1)`, [closed]);
      expect(await send(closed)).toBe('suppressed');
      expect((await state(closed)).suppress_reason).toBe('invitation_closed');
      expect(twilio.sent).toHaveLength(1);
    });

    it('an invitation row to a number that replied STOP is suppressed (no person yet), and goes again once a START lifts it', async () => {
      const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970591111119') returning id`))[0]!.id;
      const invId = (await admin<{ id: string }>(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'Fam',$2,'ar',$3,now() + interval '30 days') returning id`, [gz, phone, randomBytes(32)]))[0]!.id;
      await admin(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version) values ($1,'{invitation}','{whatsapp}','invitation_only','v1')`, [invId]);
      await admin(`update invitations set token_ciphertext = $2::bytea where id = $1`, [invId, 'tp1.INVITETOKEN']);
      const mk = async () => (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, invitation_id)
         values ($1,'whatsapp','household','invitation',$5::jsonb,'queued','invitation',$2,'ar','phone',$3,$4) returning id`, [`k:${randomUUID()}`, gz, phone, invId, JSON.stringify({ linkRef: `invitation:${invId}` })]))[0]!.id;
      const stop = (await admin<{ id: string }>(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source)
        values ($1, null, $2, 'withdrawn', '{invitation}', '{whatsapp}', 'stop_reply') returning id`, [gz, phone]))[0]!.id;
      const held = await mk();
      expect(await send(held)).toBe('suppressed');
      expect((await state(held)).suppress_reason).toBe('no_consent');
      expect(twilio.sent).toHaveLength(0);
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, stop_event_id)
        values ($1, null, $2, 'granted', '{invitation}', '{whatsapp}', 'start_reply', $3)`, [gz, phone, stop]);
      expect(await send(await mk())).toBe('accepted');
    });

    it('a test message (staff row) sends sample values with no consent, and goes now even in quiet hours', async () => {
      const staff = (await admin<{ id: string }>(`insert into users (email, name_en) values ('t@example.org','T') returning id`))[0]!.id;
      const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970592222222') returning id`))[0]!.id;
      const id = (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, status, purpose, country_id, language, contact_kind, phone_number_id)
         values ($1,'whatsapp','staff',$2,'test_message','queued','application_received',$3,'ar','phone',$4) returning id`, [`test:${randomUUID()}`, staff, gz, phone]))[0]!.id;
      nowAt = new Date('2026-12-17T20:30:00Z');
      expect(await send(id)).toBe('accepted');
      expect(twilio.sent[0]).toMatchObject({ to: '+970592222222', variables: { firstName: 'Test', refCode: 'TEST-0001', orgShortName: 'الركيزة الثالثة' } });
      expect(Object.keys(twilio.sent[0]!.variables).sort()).toEqual(['firstName', 'link', 'orgShortName', 'refCode']);
    });
  });

  describe('recipient allowlist (staging)', () => {
    const testRow = async (e164: string) => {
      const staff = (await admin<{ id: string }>(`insert into users (email, name_en) values ($1,'T') returning id`, [`t-${randomUUID()}@example.org`]))[0]!.id;
      const phone = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) on conflict (e164) do update set e164 = excluded.e164 returning id`, [e164]))[0]!.id;
      return (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, status, purpose, country_id, language, contact_kind, phone_number_id)
         values ($1,'whatsapp','staff',$2,'test_message','queued','application_received',$3,'ar','phone',$4) returning id`, [`test:${randomUUID()}`, staff, gz, phone]))[0]!.id;
    };
    const allowed = new Set(['+201080093146']);

    it('a number not on the allowlist is suppressed recipient_not_allowed and nothing reaches Twilio', async () => {
      const id = await testRow('+970593333333');
      expect(await send(id, { allowedRecipients: allowed })).toBe('suppressed');
      expect(twilio.sent).toHaveLength(0);
      expect((await admin<{ status: string; suppress_reason: string }>(`select status, suppress_reason from outbox_messages where id = $1`, [id]))[0]).toEqual({ status: 'suppressed', suppress_reason: 'recipient_not_allowed' });
    });

    it('a number on the allowlist is sent', async () => {
      const id = await testRow('+201080093146');
      expect(await send(id, { allowedRecipients: allowed })).toBe('accepted');
      expect(twilio.sent.at(-1)).toMatchObject({ to: '+201080093146' });
    });
  });

  describe('staff free-text replies (Phase 4c, Task 7)', () => {
    /** The family wrote `agoMin` minutes before nowAt; a free-text row answering it is queued. */
    const reply = async (f: Awaited<ReturnType<typeof family>>, o: { agoMin?: number; channel?: 'whatsapp' | 'sms'; body?: string } = {}) => {
      const channel = o.channel ?? 'whatsapp';
      await admin(`insert into inbound_messages (sid, country_id, channel, from_e164, body, household_id, person_id, received_at) values ($1,$2,$3,$4,'Hi',$5,$6,$7)`,
        [`SMft${randomUUID()}`, gz, channel, f.e164, f.hh, f.person, new Date(nowAt.getTime() - (o.agoMin ?? 60) * 60_000)]);
      return (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, body)
         values ($1,$2,'household','free_text','{}'::jsonb,'queued',null,$3,'ar','phone',$4,$5,$6,$7) returning id`,
        [`reply:${randomUUID()}`, channel, gz, f.phone, f.hh, f.person, o.body ?? 'نعم، التوزيع يوم الأحد']))[0]!.id;
    };

    it('within 24 hours the worker sends Body with no ContentSid, from the country sender of the channel', async () => {
      const f = await family();
      const id = await reply(f, { channel: 'sms' });
      expect(await send(id)).toBe('accepted');
      expect(twilio.sent).toEqual([expect.objectContaining({ from: '+970590000002', to: f.e164, body: 'نعم، التوزيع يوم الأحد', channel: 'sms', variables: {} })]);
      expect(twilio.sent[0]!.contentSid).toBeUndefined();
      // the log carries no text
      expect(JSON.stringify(logs)).not.toContain('التوزيع');
    });

    it('queued at 23 h 59 min but first attempted after 24 h: failed reply_window_closed, nothing sent', async () => {
      const f = await family();
      const id = await reply(f, { agoMin: 24 * 60 - 1 });
      nowAt = new Date(nowAt.getTime() + 2 * 60_000);
      expect(await send(id)).toBe('failed');
      expect(await state(id)).toMatchObject({ status: 'failed', last_error: 'reply_window_closed' });
      expect(twilio.sent).toHaveLength(0);
    });

    it('not held by quiet hours, not stopped by the type switch or the 24-hour same-template guard', async () => {
      const f = await family();
      await admin(`insert into messaging_type_settings (country_id, purpose, enabled) values ($1,'application_received',false)`, [gz]);
      nowAt = new Date('2026-12-17T20:30:00Z'); // 22:30 in Gaza
      const a = await reply(f);
      const b = await reply(f);
      expect(await send(a)).toBe('accepted');
      expect(await send(b)).toBe('accepted');
      expect(twilio.sent).toHaveLength(2);
    });

    it('a number that replied STOP is not sent to; the global pause holds it like any message', async () => {
      const f = await family();
      const id = await reply(f);
      await admin(`update messaging_config set global_paused = true where id = 1`);
      config = cfg({ globalPaused: true });
      expect(await send(id)).toBe('held');
      config = cfg();
      await admin(`update messaging_config set global_paused = false where id = 1`);
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp,sms}','stop_reply')`, [gz, f.person, f.phone]);
      await admin(`update outbox_messages set not_before = null where id = $1`, [id]);
      expect(await send(id)).toBe('suppressed');
      expect(await state(id)).toMatchObject({ suppress_reason: 'no_consent' });
      expect(twilio.sent).toHaveLength(0);
    });

    it('700 Arabic characters on SMS reserve 11 segments', async () => {
      await admin(`insert into messaging_prices (country_id, channel, est_micros) values ($1,'sms',40)`, [gz]);
      const id = await reply(await family(), { channel: 'sms', body: 'ب'.repeat(700) });
      expect(await send(id)).toBe('accepted');
      expect(await state(id)).toMatchObject({ est_cost_micros: '440' });
      expect(await budgetRow()).toMatchObject({ reserved: '440' });
    });

    it('the staging allowlist still refuses other numbers', async () => {
      const id = await reply(await family());
      expect(await send(id, { allowedRecipients: new Set(['+201080093146']) })).toBe('suppressed');
      expect(await state(id)).toMatchObject({ suppress_reason: 'recipient_not_allowed' });
      expect(twilio.sent).toHaveLength(0);
    });
  });

  describe('links by reference (R13)', () => {
    it('a revoked digital ID at send time is suppressed link_revoked and nothing reaches Twilio', async () => {
      const f = await family();
      const tokenId = await digital(f, 'tp1.REVOKED', true);
      const id = await queued(f, { vars: { linkRef: `digital:${tokenId}` } });
      expect(await send(id)).toBe('suppressed');
      expect(await state(id)).toMatchObject({ status: 'suppressed', suppress_reason: 'link_revoked' });
      expect(twilio.sent).toHaveLength(0);
      expect(opened).not.toContain(`token:digital:${tokenId}`);
    });

    it('a reference to nothing is link_revoked too', async () => {
      const f = await family();
      const id = await queued(f, { vars: { linkRef: 'digital:22222222-2222-4222-8222-222222222222' } });
      expect(await send(id)).toBe('suppressed');
      expect((await state(id)).suppress_reason).toBe('link_revoked');
    });

    it('a token that cannot be opened now, or no resolver at all, holds the row (never a message without its link)', async () => {
      const f = await family();
      const tokenId = await digital(f, 'tp1.X');
      const broken = linkResolver({ open: async () => { throw new Error('kms down tp1.X'); } }, 'https://bms.example.org');
      const a = await queued(f, { vars: { linkRef: `digital:${tokenId}` } });
      expect(await send(a, { links: broken })).toBe('held');
      expect(await state(a)).toMatchObject({ status: 'queued', hold_reason: 'link_unavailable' });
      const b = await queued(f, { vars: { linkRef: `digital:${tokenId}` } });
      expect(await send(b, { links: undefined })).toBe('held');
      expect(twilio.sent).toHaveLength(0);
      expect(JSON.stringify(await admin(`select * from outbox_messages where id = any($1)`, [[a, b]]))).not.toContain('tp1.');
    });

    it('the database refuses a stored plaintext link and a malformed reference', async () => {
      const f = await family();
      await expect(queued(f, { vars: { link: 'https://bms.example.org/id#tp1.abc' } })).rejects.toMatchObject({ code: '23514' });
      await expect(queued(f, { vars: { linkRef: 'digital:not-a-uuid' } })).rejects.toMatchObject({ code: '23514' });
    });
  });

  describe('duplicate guard', () => {
    it('a second identical send within 24 h is suppressed; after 24 h it is sent; a manual resend is sent', async () => {
      const f = await family();
      const a = await queued(f);
      expect(await send(a)).toBe('accepted');
      const b = await queued(f);
      expect(await send(b)).toBe('suppressed');
      expect((await state(b)).suppress_reason).toBe('duplicate_recent');
      await admin(`update outbox_messages set sent_at = now() - interval '25 hours' where id = $1`, [a]);
      expect(await send(await queued(f))).toBe('accepted');
      const m = await queued(f);
      await admin(`update outbox_messages set idempotency_key = 'manual:' || id where id = $1`, [m]);
      expect(await send(m)).toBe('accepted');
      expect(twilio.sent).toHaveLength(3);
    });
  });

  describe('duplicate guard under concurrency (I2)', () => {
    it('two rows for the same number and template claimed at once send exactly one; the others wait and are then suppressed as duplicates', async () => {
      const f = await family();
      const ids = await Promise.all([queued(f), queued(f), queued(f)]);
      const out = await Promise.all(ids.map((id) => send(id)));
      expect(out.filter((o) => o === 'accepted')).toHaveLength(1);
      expect(out.filter((o) => o === 'held')).toHaveLength(2);
      expect(twilio.sent).toHaveLength(1);
      const waiting = await admin<{ id: string; hold_reason: string }>(`select id, hold_reason from outbox_messages where id = any($1) and status = 'queued'`, [ids]);
      expect(waiting.map((r) => r.hold_reason)).toEqual(['duplicate_in_flight', 'duplicate_in_flight']);
      await admin(`update outbox_messages set not_before = now() - interval '1 second' where id = any($1)`, [waiting.map((r) => r.id)]);
      for (const w of waiting) expect(await send(w.id)).toBe('suppressed');
      expect(twilio.sent).toHaveLength(1);
      expect((await state(waiting[0]!.id)).suppress_reason).toBe('duplicate_recent');
    });

    /** Head and spouse on one phone: two rows, same template. The head's row is in flight (claimed first); the spouse's row meets it. */
    const sharedPhone = async () => {
      const head = await family({ consent: false });
      const spouse = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender) values ($1,$2,'spouse','Omar Saleh','عمر صالح','1983-01-01','male') returning id`, [gz, head.hh]))[0]!.id;
      await admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, spouse, head.phone]);
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates}','{whatsapp,sms}','staff_recorded')`, [gz, spouse, head.phone]);
      const a = await queued(head);
      const b = await queued({ ...head, person: spouse });
      await admin(`update outbox_messages set status = 'processing', claimed_at = now() - interval '1 minute', attempts = 1 where id = $1`, [a]);
      return { a, b };
    };

    it('I3: the earlier row is suppressed for no consent: the spouse row waits, then is sent', async () => {
      const { a, b } = await sharedPhone();
      expect(await send(b)).toBe('held');
      expect(await state(b)).toMatchObject({ status: 'queued', hold_reason: 'duplicate_in_flight' });
      expect(twilio.sent).toHaveLength(0);
      await admin(`update outbox_messages set status = 'suppressed', suppress_reason = 'no_consent', claimed_at = null where id = $1`, [a]);
      await admin(`update outbox_messages set not_before = now() - interval '1 second' where id = $1`, [b]);
      expect(await send(b)).toBe('accepted');
      expect(twilio.sent).toHaveLength(1);
    });

    it('I3: the earlier row is sent: the later row waits, then is suppressed as a duplicate', async () => {
      const { a, b } = await sharedPhone();
      expect(await send(b)).toBe('held');
      await admin(`update outbox_messages set status = 'accepted', provider_id = 'SMearlier', sent_at = now() where id = $1`, [a]);
      await admin(`update outbox_messages set not_before = now() - interval '1 second' where id = $1`, [b]);
      expect(await send(b)).toBe('suppressed');
      expect((await state(b)).suppress_reason).toBe('duplicate_recent');
      expect(twilio.sent).toHaveLength(0);
    });
  });

  describe('distribution reminders (4c task 5)', () => {
    let program: string;
    let loc: string;
    beforeAll(async () => {
      program = (await admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('RMND','y','Reminders') returning id`))[0]!.id;
      loc = (await admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Rimal Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
      await admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'distribution_reminder','ar','HXok')`, [gz]);
    });
    beforeEach(async () => {
      await admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,'distribution_reminder',true,'d2')`, [gz]);
    });
    /** A scheduled distribution on 19 Dec 2026 (now is 17 Dec, 12:00 Gaza), one waiting recipient, and a reminder row for `day`. */
    const setup = async (o: { day?: string; version?: number; status?: string; lateUntil?: string | null } = {}) => {
      const f = await family();
      await admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{distribution_reminders}','{whatsapp,sms}','staff_recorded')`, [gz, f.person, f.phone]);
      const d = (await admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, date, late_until, location_id, fund_rule, currency, status)
        values ($1,$2,$3,'Winter','2026-12-19',$4,$5,'zakat_and_sadaqah','USD','pending') returning id`, [gz, `R-${randomUUID().slice(0, 8)}`, program, o.lateUntil ?? null, loc]))[0]!.id;
      const r = (await admin<{ id: string }>(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning id`, [gz, d, f.hh]))[0]!.id;
      await admin(`update distributions set status = 'scheduled' where id = $1`, [d]);
      const row = (day: string, version = 1) => admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
         values ($1,'whatsapp','household','distribution_reminder',$2::jsonb,'queued','distribution_reminder',$3,'ar','phone',$4,$5,$6) returning id`,
        [`remind:${d}:v${version}:${r}:${day}`, JSON.stringify({ distributionId: d, recipientId: r, scheduleVersion: String(version), reminderDate: day }), gz, f.phone, f.hh, f.person]).then((x) => x[0]!.id);
      return { f, d, r, row, id: await row(o.day ?? '2026-12-17', o.version ?? 1) };
    };
    const problems = async (hh: string) => (await admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem'`, [hh])).length;

    it('a needed reminder goes out with the localized date and the place, and its internal fields are never sent', async () => {
      const s = await setup();
      expect(await send(s.id)).toBe('accepted');
      expect(twilio.sent[0]!.variables).toEqual({ firstName: 'أمل', refCode: expect.any(String), link: '', orgShortName: 'الركيزة الثالثة', date: '19 ديسمبر 2026', place: 'Rimal Hall' });
    });

    it('collected, removed, a distribution no longer scheduled, or an old version -> reminder_not_needed', async () => {
      const a = await setup();
      await admin(`update distribution_recipients set status = 'absent' where id = $1`, [a.r]);
      const b = await setup();
      await admin(`update distribution_recipients set status = 'removed' where id = $1`, [b.r]);
      const c = await setup();
      await admin(`update distributions set status = 'cancelled' where id = $1`, [c.d]);
      const old = await setup();
      await admin(`update distributions set schedule_version = 2 where id = $1`, [old.d]);
      for (const s of [a, b, c, old]) {
        expect(await send(s.id)).toBe('suppressed');
        expect(await state(s.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'reminder_not_needed' });
      }
      expect(twilio.sent).toHaveLength(0);
    });

    it('a late-collection repeat after the last collection date is not needed', async () => {
      const s = await setup({ day: '2026-12-22', lateUntil: '2026-12-21' });
      nowAt = new Date('2026-12-22T08:00:00Z');
      expect(await send(s.id)).toBe('suppressed');
      expect(await state(s.id)).toMatchObject({ suppress_reason: 'reminder_not_needed' });
    });

    it('still unsent at 21:00 on its date -> reminder_expired', async () => {
      const s = await setup();
      nowAt = new Date('2026-12-17T19:00:00Z'); // 21:00 in Gaza
      expect(await send(s.id)).toBe('suppressed');
      expect(await state(s.id)).toMatchObject({ suppress_reason: 'reminder_expired' });
      expect(twilio.sent).toHaveLength(0);
    });

    it('the d1 reminder and the one on the day, under 24 hours apart, are both sent', async () => {
      const s = await setup({ day: '2026-12-18' });
      nowAt = new Date('2026-12-18T16:00:00Z');
      expect(await send(s.id)).toBe('accepted');
      const day = await s.row('2026-12-19');
      nowAt = new Date('2026-12-19T07:00:00Z');
      expect(await send(day)).toBe('accepted');
      expect(twilio.sent).toHaveLength(2);
    });

    it('two reminders of one distribution for the same date to one number (two children sharing it) send once', async () => {
      const s = await setup();
      const r2 = randomUUID(); // the second child's recipient row: only its key differs here
      const twin = (await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
         values ($1,'whatsapp','household','distribution_reminder',$2::jsonb,'queued','distribution_reminder',$3,'ar','phone',$4,$5,$6) returning id`,
        [`remind:${s.d}:v1:${r2}:2026-12-17`, JSON.stringify({ distributionId: s.d, recipientId: s.r, scheduleVersion: '1', reminderDate: '2026-12-17' }), gz, s.f.phone, s.f.hh, s.f.person]))[0]!.id;
      expect(await send(s.id)).toBe('accepted');
      expect(await send(twin)).toBe('suppressed');
      expect(await state(twin)).toMatchObject({ suppress_reason: 'duplicate_recent' });
    });

    it('a failed d2 reminder opens message_problem; a failure on the distribution day does not', async () => {
      twilio.send = () => Promise.reject(new TwilioHttpError(400, 'https://api.twilio.com/x'));
      const early = await setup();
      expect(await send(early.id)).toBe('failed');
      expect(await problems(early.f.hh)).toBe(1);
      const onDay = await setup({ day: '2026-12-19' });
      nowAt = new Date('2026-12-19T08:00:00Z');
      expect(await send(onDay.id)).toBe('failed');
      expect(await problems(onDay.f.hh)).toBe(0);
    });

    it('a reminder for a recipient and date already sent under another version is not sent again', async () => {
      const s = await setup();
      await admin(`update outbox_messages set status = 'sent', sent_at = now() - interval '2 days' where id = $1`, [s.id]);
      await admin(`update distributions set schedule_version = 2 where id = $1`, [s.d]);
      const again = await s.row('2026-12-17', 2);
      expect(await send(again)).toBe('suppressed');
      expect(await state(again)).toMatchObject({ suppress_reason: 'duplicate_recent' });
      expect(twilio.sent).toHaveLength(0);
    });

    it('a reminder already sent for that day is sent again when it announced another date or place', async () => {
      const s = await setup();
      await admin(`update outbox_messages set status = 'sent', sent_at = now() - interval '2 days', vars = vars || '{"distributionDate":"2026-12-20"}'::jsonb where id = $1`, [s.id]);
      await admin(`update distributions set schedule_version = 2 where id = $1`, [s.d]);
      const corrected = (await admin<{ id: string }>(`update outbox_messages set vars = vars || '{"distributionDate":"2026-12-19"}'::jsonb where id = $1 returning id`, [await s.row('2026-12-17', 2)]))[0]!.id;
      expect(await send(corrected)).toBe('accepted');
    });

    it('internal reminder fields are refused on any other purpose (database allowlist)', async () => {
      const f = await family();
      await expect(queued(f, { vars: { reminderDate: '2026-12-17' } })).rejects.toThrow(/household_vars_allowlist/);
    });
  });

  describe('dispatch', () => {
    it('a pause hold waits 5 minutes, and 250 held rows do not block a newly due row', async () => {
      const f = await family();
      await admin(`update countries set settings = settings || '{"messagingPaused": true}'::jsonb where id = $1`, [gz]);
      const first = await queued(f);
      nowAt = new Date();
      expect(await send(first)).toBe('held');
      const wait = new Date((await state(first)).not_before).getTime() - Date.now();
      expect(wait).toBeGreaterThan(4 * 60_000);
      await admin(`update countries set settings = settings || '{"messagingPaused": false}'::jsonb where id = $1`, [gz]);
      await admin(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, not_before, hold_reason)
        select 'held:' || g, 'whatsapp', 'household', 'application_received', 'queued', 'application_received', $1, 'ar', 'phone', $2, $3, $4, now() + interval '5 minutes', 'paused' from generate_series(1, 250) g`, [gz, f.phone, f.hh, f.person]);
      const fresh = await queued(f);
      const handed: string[] = [];
      await dispatchDue(db, async (x) => void handed.push(x));
      expect(handed).toEqual([fresh]);
    });

    it('hands over only rows that are due and not paused', async () => {
      const f = await family();
      const due = await queued(f);
      await queued(f, { notBefore: '2999-01-01T00:00:00Z' });
      const handed: string[] = [];
      expect(await dispatchDue(db, async (x) => void handed.push(x))).toBe(1);
      expect(handed).toEqual([due]);
    });
  });
});

describe('render variables', () => {
  it('variables outside the allowlist are refused at render time', () => {
    expect(buildVariables({ linkRef: 'digital:x', reason: 'zakat' }, { firstName: 'A', refCode: 'R' }, 'en')).toEqual({ ok: false, variable: 'reason' });
    // a plaintext link is not a storable variable any more
    expect(buildVariables({ link: 'https://x' }, { firstName: 'A', refCode: 'R' }, 'en')).toEqual({ ok: false, variable: 'link' });
    expect(buildVariables({ amount: 5 }, { firstName: 'A', refCode: 'R' }, 'en')).toEqual({ ok: false, variable: 'amount' });
  });
  it('sends exactly the four allowed names, empty when unknown', () => {
    const r = buildVariables({}, { firstName: null, refCode: null }, 'en');
    expect(r).toEqual({ ok: true, variables: { firstName: '', refCode: '', link: '', orgShortName: 'Third Pillar' } });
  });
});

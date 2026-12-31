import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import type { AlertHook, EmailSender, OutgoingEmail } from '../email-ports';
import { linkResolver } from '../messaging/link';
import { sendEmail } from './send-email';
import { dispatchDue } from './send-household-message';

class FakeSender implements EmailSender {
  sent: OutgoingEmail[] = [];
  fail: Error | null = null;
  async send(m: OutgoingEmail) {
    if (this.fail) throw this.fail;
    this.sent.push(m);
    return { messageId: `ses-${randomUUID()}` };
  }
}

describe('email.send job: family approval email', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let n = 0;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  let sender: FakeSender;
  const logs: string[] = [];
  const links = linkResolver({ open: async (enc: Buffer) => enc.toString('utf8') }, 'https://bms.example.org');
  const deps = (over: Record<string, unknown> = {}) => ({ db, sender, alert: (() => undefined) as AlertHook, log: { error: (m: string) => void logs.push(m), info: (m: string) => void logs.push(m) }, links, ...over });
  const state = async (id: string) => (await admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const setSettings = (s: object) => admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify(s)]);

  /** A household with a head, an email consent for the approval purposes, a live digital ID and a queued email row naming it. */
  async function queued(o: { consent?: boolean; revoked?: boolean; lang?: 'ar' | 'en'; vars?: object } = {}) {
    const hh = (await admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff',$2,$3) returning id`, [gz, o.lang ?? 'en', `GZ-${++n}`]))[0]!.id;
    const person = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender) values ($1,$2,'head','Amal Saleh','أمل صالح','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const email = `family${n}@example.org`;
    if (o.consent !== false) {
      await admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates,digital_id}','{email}','staff_recorded')`, [gz, person, email]);
    }
    const token = `tp1.TOKEN${n}`;
    const digital = (await admin<{ id: string }>(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, token_ciphertext, revoked_at, revoked_by, revoke_reason)
      values ($1,$2,'digital',sha256($3::bytea),(select id from users where is_system),$4,'head',$3::bytea,$5,$6,$7) returning id`,
      [gz, hh, token, person, o.revoked ? new Date() : null, o.revoked ? (await admin<{ id: string }>(`select id from users where is_system`))[0]!.id : null, o.revoked ? 'lost' : null]))[0]!.id;
    const id = (await admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, email, household_id, person_id)
       values ($1,'email','household','approval_digital_id',$2::jsonb,'queued','approval_digital_id',$3,$4,'email',$5,$6,$7) returning id`,
      [`k:${randomUUID()}`, JSON.stringify(o.vars ?? { linkRef: `digital:${digital}` }), gz, o.lang ?? 'en', email, hh, person]))[0]!.id;
    return { id, token, email };
  }

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    await admin(`update messaging_config set global_paused = false where id = 1`);
    await setSettings({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00' });
  });
  afterAll(async () => { await tdb.stop(); });

  it('sends the approval email with the link composed from the token reference, and stores only the SES id', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const m = await queued({ lang: 'ar' });
    expect(await sendEmail(deps(), m.id)).toBe('sent');
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!).toMatchObject({ to: m.email, subject: 'تمت الموافقة على طلبكم – بطاقة العائلة جاهزة' });
    expect(sender.sent[0]!.html).toContain(`https://bms.example.org/id#${m.token}`);
    expect(sender.sent[0]!.html).toContain('GZ-');
    const row = await state(m.id);
    expect(row.status).toBe('sent');
    expect(row.provider_id).toMatch(/^ses-/);
    // the link is never written back
    expect(JSON.stringify(row)).not.toContain(m.token);
    expect(logs.join('\n')).not.toContain(m.token);
    expect(logs.join('\n')).not.toContain(m.email);
  });

  it('an address given on the application gets the approval email without a consent, unless email was withdrawn since; another address needs a consent', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const onForm = (m: { id: string }, email: string) => admin(`update persons set details = jsonb_build_object('email', $2::text) where id = (select person_id from outbox_messages where id = $1)`, [m.id, email]);
    const given = await queued({ consent: false });
    await onForm(given, ` ${given.email.toUpperCase()}`);
    expect(await sendEmail(deps(), given.id)).toBe('sent');
    const withdrawn = await queued({ consent: false });
    await onForm(withdrawn, withdrawn.email);
    await admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) values ($1,(select person_id from outbox_messages where id = $2),$3,'withdrawn','{application_updates,digital_id}','{email}','staff_recorded')`, [gz, withdrawn.id, withdrawn.email]);
    await sendEmail(deps(), withdrawn.id);
    expect(await state(withdrawn.id)).toMatchObject({ status: 'suppressed' });
    const other = await queued({ consent: false });
    await onForm(other, 'someone-else@example.org');
    await sendEmail(deps(), other.id);
    expect(await state(other.id)).toMatchObject({ status: 'suppressed' });
    expect(sender.sent.map((m) => m.to)).toEqual([given.email]);
  });

  it('the global pause and the country pause hold the email (queued, hold_reason paused); unpausing lets dispatch release it and it is sent', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const m = await queued();
    await admin(`update messaging_config set global_paused = true where id = 1`);
    await sendEmail(deps(), m.id);
    expect(await state(m.id)).toMatchObject({ status: 'queued', hold_reason: 'paused' });
    expect(sender.sent).toHaveLength(0);
    const enq: string[] = [];
    await dispatchDue(db, async () => undefined, 200, async (id) => void enq.push(id));
    expect(enq).not.toContain(m.id); // still paused: not released
    await admin(`update messaging_config set global_paused = false where id = 1`);
    await setSettings({ messagingPaused: true });
    await sendEmail(deps(), m.id);
    expect((await state(m.id)).status).toBe('queued');
    await setSettings({ messagingPaused: false });
    await admin(`update outbox_messages set not_before = null where id = $1`, [m.id]);
    await dispatchDue(db, async () => undefined, 200, async (id) => void enq.push(id));
    expect(enq).toContain(m.id);
    expect(await sendEmail(deps(), m.id)).toBe('sent');
    expect(sender.sent).toHaveLength(1);
  });

  it('a locked country holds the email like a pause; unlocking lets dispatch release it and it is sent', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const m = await queued();
    const enq: string[] = [];
    await admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      await dispatchDue(db, async () => undefined, 200, async (id) => void enq.push(id));
      expect(enq).not.toContain(m.id);
      await sendEmail(deps(), m.id);
      expect(await state(m.id)).toMatchObject({ status: 'queued', hold_reason: 'paused' });
      expect(sender.sent).toHaveLength(0);
    } finally {
      await admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
    await admin(`update outbox_messages set not_before = null where id = $1`, [m.id]);
    await dispatchDue(db, async () => undefined, 200, async (id) => void enq.push(id));
    expect(enq).toContain(m.id);
    expect(await sendEmail(deps(), m.id)).toBe('sent');
  });

  it('quiet hours hold the email until the window ends', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true, quietStart: '21:00', quietEnd: '07:00' });
    const m = await queued();
    const night = new Date('2026-12-17T20:00:00Z'); // 22:00 in Gaza
    await sendEmail(deps({ now: () => night }), m.id);
    const row = await state(m.id);
    expect(row).toMatchObject({ status: 'queued', hold_reason: 'quiet_hours' });
    expect(new Date(row.not_before).getTime()).toBeGreaterThan(night.getTime());
    expect(sender.sent).toHaveLength(0);
    await setSettings({ quietStart: '00:00', quietEnd: '00:00' });
  });

  it('a country that no longer allows family email suppresses the row (no_contact) and sends nothing', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: false });
    const m = await queued();
    await sendEmail(deps(), m.id);
    expect(await state(m.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_contact' });
    expect(sender.sent).toHaveLength(0);
  });

  it('consent withdrawn while it waited -> no_consent; a revoked digital ID -> link_revoked', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const a = await queued({ consent: false });
    await sendEmail(deps(), a.id);
    expect(await state(a.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
    const b = await queued({ revoked: true });
    await sendEmail(deps(), b.id);
    expect(await state(b.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'link_revoked' });
    expect(sender.sent).toHaveLength(0);
  });

  it('a token that cannot be opened now puts the row back for a retry; a failed SES call is failed, never resent', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const a = await queued();
    const broken = linkResolver({ open: async () => { throw new Error('kms down'); } }, 'https://bms.example.org');
    await expect(sendEmail(deps({ links: broken }), a.id)).rejects.toThrow('link unavailable');
    expect((await state(a.id)).status).toBe('queued');
    expect(sender.sent).toHaveLength(0);
    await expect(sendEmail(deps({ links: undefined }), a.id)).rejects.toThrow();
    sender.fail = new Error('SES said no for family1@example.org');
    expect(await sendEmail(deps(), a.id)).toBe('failed');
    const row = await state(a.id);
    expect(row.status).toBe('failed');
    expect(row.last_error).toBe('send failed: Error'); // the error text could echo the address: only its class is kept
  });
});

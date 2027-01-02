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
  const deps = (over: Record<string, unknown> = {}) => ({ db, sender, alert: (() => undefined) as AlertHook, log: { error: (m: string) => void logs.push(m), info: (m: string) => void logs.push(m) }, links, baseUrl: 'https://bms.example.org', ...over });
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
    expect(sender.sent[0]!).toMatchObject({ to: m.email, subject: 'تمت الموافقة على طلبكم', family: true });
    // the family's code is inside the message, not at a web address
    expect(sender.sent[0]!.inline).toMatchObject([{ cid: 'family-id-qr', contentType: 'image/png' }]);
    expect(sender.sent[0]!.inline![0]!.data.length).toBeGreaterThan(200);
    expect(sender.sent[0]!.html).toContain('cid:family-id-qr');
    expect(sender.sent[0]!.html).toContain('https://bms.example.org/brand/logo-email-white.png');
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

  it('every email has its own unsubscribe code, kept as a hash only; once pressed, an email that waits is not sent, until the person agrees again', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const m = await queued();
    const waiting = await queued();
    await admin(`update outbox_messages w set email = o.email, person_id = o.person_id, household_id = o.household_id, vars = o.vars from outbox_messages o where w.id = $1 and o.id = $2`, [waiting.id, m.id]);
    expect(await sendEmail(deps(), m.id)).toBe('sent');
    const mail = sender.sent[0]!;
    const code = /https:\/\/bms\.example\.org\/apply\/e#(tp1\.[\w-]{43})/.exec(mail.html)![1]!;
    expect(mail.text).toContain(`/apply/e#${code}`);
    expect(mail.unsubscribe).toBe(`https://bms.example.org/api/public/apply/email/one-click/${code}`);
    expect((await admin(`select 1 from outbox_messages where id = $1 and unsubscribe_hash = sha256($2::text::bytea)`, [m.id, code]))).toHaveLength(1);
    expect(JSON.stringify(await state(m.id)) + logs.join('\n')).not.toContain(code);
    await admin(`select app.public_email_stop(sha256($1::text::bytea), true)`, [code]);
    await sendEmail(deps(), waiting.id);
    expect(await state(waiting.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
    await admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) select country_id, person_id, email, 'granted', '{application_updates,digital_id}', '{email}', 'public_form' from outbox_messages where id = $1`, [m.id]);
    await admin(`update outbox_messages set status = 'queued', suppress_reason = null where id = $1`, [waiting.id]);
    expect(await sendEmail(deps(), waiting.id)).toBe('sent');
  });

  it('an email staff sent by hand has the text in use of its template; it needs the consent for these emails and the sign-off, and no type switch', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '' });
    const [user] = await admin<{ id: string }>(`select id from users where is_system`);
    const [t] = await admin<{ id: string }>(`insert into email_templates (name, created_by) values ('Visit', $1) returning id`, [user!.id]);
    const byHand = async (purposes: string) => {
      const m = await queued({ consent: false });
      await admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) select country_id, person_id, email, 'granted', $2::text[], '{email}', 'staff_recorded' from outbox_messages where id = $1`, [m.id, purposes]);
      await admin(`update outbox_messages set template = 'custom_email', email_template_id = $2, purpose = null, vars = '{}' where id = $1`, [m.id, t!.id]);
      return m;
    };
    const textless = await byHand('{assistance_notifications}');
    expect(await sendEmail(deps(), textless.id)).toBe('failed');
    const text = (body: string) => JSON.stringify({ en: { subject: 'A visit', heading: 'Title', body }, ar: { subject: 'زيارة', heading: 'عنوان', body: 'نص' } });
    await admin(`insert into email_wordings (purpose, template_id, texts, edited_by) values ('custom', $1, $2::jsonb, $3)`, [t!.id, text('We will visit you[, or call {phone}].'), user!.id]);
    await admin(`update email_wordings set version = 2, in_use_from = now(), approved_by = $2 where template_id = $1`, [t!.id, user!.id]);
    await admin(`insert into email_wordings (purpose, template_id, texts, edited_by) values ('custom', $1, $2::jsonb, $3)`, [t!.id, text('A draft'), user!.id]);
    const good = await byHand('{assistance_notifications}');
    expect(await sendEmail(deps(), good.id)).toBe('sent');
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!).toMatchObject({ to: good.email, subject: 'A visit', family: true });
    expect(sender.sent[0]!.text).toContain('Amal');
    expect(sender.sent[0]!.text).toContain('We will visit you.');
    expect(sender.sent[0]!.unsubscribe).toContain('/one-click/');
    const other = await byHand('{application_updates}');
    await sendEmail(deps(), other.id);
    expect(await state(other.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
    await setSettings({ familyEmailWordingApproved: false });
    const off = await byHand('{assistance_notifications}');
    await sendEmail(deps(), off.id);
    expect(await state(off.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'type_disabled' });
    expect(sender.sent).toHaveLength(1);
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

  it('uses the text approved last, in the language of the family, and never a draft', async () => {
    sender = new FakeSender();
    await setSettings({ familyEmailAllowed: true });
    const save = (mark: string) => admin(`insert into email_wordings (purpose, texts, edited_by) values ('approval_digital_id', $1, (select id from users where is_system))`,
      [JSON.stringify({ en: { subject: `Good news ${mark}` }, ar: { subject: `خبر سار ${mark}` } })]);
    const approve = (version: number) => admin(`update email_wordings set version = $1, in_use_from = now(), approved_by = edited_by where purpose = 'approval_digital_id' and in_use_from is null`, [version]);
    await save('two'); await approve(2);
    await save('three'); await approve(3);
    await save('draft');
    await sendEmail(deps(), (await queued({ lang: 'en' })).id);
    await sendEmail(deps(), (await queued({ lang: 'ar' })).id);
    expect(sender.sent.map((m) => m.subject)).toEqual(['Good news three', 'خبر سار three']);
    expect(sender.sent[0]!.text).toContain('We are pleased to tell you'); // a field the saved text does not have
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

  describe('the other emails', () => {
    const PURPOSES = { application_received: 'application_updates', waiting_list: 'application_updates', not_approved: 'application_updates', additional_document: 'application_updates', distribution_reminder: 'distribution_reminders' } as const;
    const on = () => setSettings({ familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+20 2 555 0100', idDisplay: {} });
    const typeOn = (p: string) => admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,$2,true,'immediate') on conflict (country_id, purpose) do update set enabled = true`, [gz, p]);
    /** Turns a queued approval row into a row of another purpose. */
    async function row(purpose: keyof typeof PURPOSES, vars: object = {}) {
      await typeOn(purpose);
      const m = await queued({ vars: {} });
      await admin(`update outbox_messages set purpose = $2, template = $2, vars = $3::jsonb where id = $1`, [m.id, purpose, JSON.stringify(vars)]);
      await admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) select country_id, person_id, email, 'granted', array[$2], '{email}', 'staff_recorded' from outbox_messages where id = $1`, [m.id, PURPOSES[purpose]]);
      return { ...m, household: (await state(m.id)).household_id as string };
    }
    const program = async (name: string) => (await admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,$2,$3,true) returning id`, [`P-${randomUUID().slice(0, 8)}`, `${name} ع`, name]))[0]!.id;

    it('wait for the sign-off: until the wording is approved only the approval email goes', async () => {
      sender = new FakeSender();
      await on();
      await setSettings({ familyEmailWordingApproved: false });
      const m = await row('not_approved');
      await sendEmail(deps(), m.id);
      expect(await state(m.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'type_disabled' });
      expect(await sendEmail(deps(), (await queued()).id)).toBe('sent');
    });

    it('received shows the reference of the application page; not approved gives no reason; neither has a code attached', async () => {
      sender = new FakeSender();
      await on();
      const a = await row('application_received');
      expect(await sendEmail(deps(), a.id)).toBe('sent');
      expect(sender.sent[0]!.subject).toBe(`Application Received (TP-${a.household.replace(/-/g, '').slice(0, 8).toUpperCase()})`);
      expect(await sendEmail(deps(), (await row('not_approved')).id)).toBe('sent');
      expect(sender.sent[1]!.subject).toBe('An update on your application');
      expect(sender.sent.every((x) => !x.inline)).toBe(true);
    });

    it('waiting list names the programs the family waits for, not the ones it has', async () => {
      sender = new FakeSender();
      await on();
      const m = await row('waiting_list');
      for (const [name, status] of [['Winter Food', 'waiting_list'], ['Cash Help', 'active']] as const) {
        await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,$4)`, [gz, m.household, await program(name), status]);
      }
      expect(await sendEmail(deps(), m.id)).toBe('sent');
      expect(sender.sent[0]!.text).toContain('added to the waiting list for Winter Food.');
      expect(sender.sent[0]!.text).not.toContain('Cash Help');
    });

    it('the document request lists what is missing with the upload link; nothing missing any more, or a link that ran out: not sent', async () => {
      sender = new FakeSender();
      await on();
      const ask = async (purpose: 'additional_document' | 'application_received', o: { arrived?: boolean; days?: number } = {}) => {
        const m = await row(purpose);
        const link = randomUUID();
        await admin(`insert into upload_links (id, country_id, household_id, token_hash, token_ciphertext, issued_by, issued_at, expires_at)
          values ($1,$2,$3,sha256($4::bytea),$4::bytea,(select id from users where is_system limit 1), now() - interval '30 days', now() + make_interval(days => $5::int))`, [link, gz, m.household, `tp1.UP${link}`, o.days ?? 14]);
        if (!o.arrived) await admin(`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
          select $1, $2, (select id from persons where household_id = $2 limit 1), id, 'general', 'missing', 'lost' from document_types where name_en = 'Birth Certificate'`, [gz, m.household]);
        await admin(`update outbox_messages set vars = $2::jsonb where id = $1`, [m.id, JSON.stringify({ linkRef: `upload:${link}` })]);
        return { ...m, url: `https://bms.example.org/apply/u#tp1.UP${link}` };
      };
      const a = await ask('additional_document');
      expect(await sendEmail(deps(), a.id)).toBe('sent');
      expect(sender.sent[0]!.text).toContain('Birth Certificate');
      expect(sender.sent[0]!.text).toContain(a.url);
      for (const o of [{ arrived: true }, { days: -1 }]) {
        const m = await ask('additional_document', o);
        await sendEmail(deps(), m.id);
        expect(await state(m.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'link_revoked' });
      }
      // "Application received" goes either way: with its upload line, or without it
      const b = await ask('application_received');
      expect(await sendEmail(deps(), b.id)).toBe('sent');
      expect(sender.sent.at(-1)!.text).toContain(`Some documents are still needed. You can upload them here: ${b.url}`);
      expect(await sendEmail(deps(), (await ask('application_received', { arrived: true })).id)).toBe('sent');
      expect(sender.sent.at(-1)!.text).not.toContain('Some documents');
    });

    it('approval shows programs, covered names and what the country allows on the card', async () => {
      sender = new FakeSender();
      await on();
      const m = await queued();
      const { household_id: hh } = await state(m.id);
      await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [gz, hh, await program('Orphan Care')]);
      await admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'child','Omar Saleh','2015-01-01','male')`, [gz, hh]);
      expect(await sendEmail(deps(), m.id)).toBe('sent');
      expect(sender.sent[0]!.text).toContain('Programs: Orphan Care\nCovers: Omar');
      const again = await queued();
      await admin(`update outbox_messages set household_id = $2, person_id = (select person_id from outbox_messages where id = $3), email = (select email from outbox_messages where id = $3) where id = $1`, [again.id, hh, m.id]);
      await setSettings({ idDisplay: { coveredMembers: false, programs: false } });
      expect(await sendEmail(deps(), again.id)).toBe('sent');
      expect(sender.sent[1]!.text).not.toMatch(/Omar|Orphan Care/);
    });

    it('a reminder names the program, day, hours, place and map; one no longer needed is not sent', async () => {
      sender = new FakeSender();
      await on();
      const m = await row('distribution_reminder');
      const loc = (await admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
      const p = await program('Winter Food Parcels');
      const d = (await admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, start_time, end_time, location_id, fund_rule, currency)
        values ($1,$2,$3,'Winter','scheduled','2099-03-10','09:00','15:00',$4,'sadaqah_only','ILS') returning id`, [gz, `D-${randomUUID().slice(0, 8)}`, p, loc]))[0]!.id;
      const r = (await admin<{ id: string }>(`insert into distribution_recipients (distribution_id, country_id, household_id, status) values ($1,$2,$3,'waiting') returning id`, [d, gz, m.household]))[0]!.id;
      const vars = { distributionId: d, recipientId: r, scheduleVersion: '1', reminderDate: '2099-03-08', distributionDate: '2099-03-10', locationId: loc };
      await admin(`update outbox_messages set vars = $2::jsonb where id = $1`, [m.id, JSON.stringify(vars)]);
      expect(await sendEmail(deps(), m.id)).toBe('sent');
      expect(sender.sent[0]!.subject).toBe('Reminder: Aid Distribution on Tue 10 Mar 2099');
      expect(sender.sent[0]!.text.replace(/[\u2066\u2068\u2069]/g, '')).toContain('NEXT DISTRIBUTION · Winter Food Parcels\nTue 10 Mar 2099 · 09:00–15:00\nHall, Main St\nGet directions: https://maps.google.com/?q=1,2');
      const late = await row('distribution_reminder', { ...vars, scheduleVersion: '7' });
      await sendEmail(deps(), late.id);
      expect(await state(late.id)).toMatchObject({ status: 'suppressed', suppress_reason: 'reminder_not_needed' });
    });

    it.each([
      ['approval_digital_id', 'en'], ['approval_digital_id', 'ar'], ['waiting_list', 'en'], ['waiting_list', 'ar'], ['distribution_reminder', 'en'], ['distribution_reminder', 'ar'],
    ] as const)('%s in %s shows only the name for families of a program that has one, and the normal name of one that has none', async (purpose, lang) => {
      sender = new FakeSender();
      await on();
      await setSettings({ idDisplay: {} });
      const real = { ar: 'مساعدة مرضى السرطان', en: 'Help for Cancer Patients' };
      const shown = { ar: 'الدعم العام', en: 'General Support' };
      const plain = { ar: 'سلة الشتاء ع', en: 'سلة الشتاء' };
      const hidden = await program('x');
      await admin(`update programs set name_ar = $2, name_en = $3, public_name_ar = $4, public_name_en = $5 where id = $1`, [hidden, real.ar, real.en, shown.ar, shown.en]);
      const open = await program(plain.en);
      const loc = (await admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,$2,'Main St','https://maps.google.com/?q=1,2') returning id`, [gz, `Hall ${randomUUID()}`]))[0]!.id;
      const send = async (programs: string[], title: string) => {
        const m = purpose === 'approval_digital_id' ? await queued({ lang }) : await row(purpose);
        await admin(`update outbox_messages set language = $2 where id = $1`, [m.id, lang]);
        const hh = (await state(m.id)).household_id as string;
        for (const p of programs) await admin(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,$4)`, [gz, hh, p, purpose === 'waiting_list' ? 'waiting_list' : 'active']);
        if (purpose !== 'waiting_list') {
          const d = (await admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, start_time, end_time, location_id, fund_rule, currency)
            values ($1,$2,$3,$4,'scheduled','2099-03-10','09:00','15:00',$5,'sadaqah_only','ILS') returning id`, [gz, `D-${randomUUID().slice(0, 8)}`, programs[0], title, loc]))[0]!.id;
          const r = (await admin<{ id: string }>(`insert into distribution_recipients (distribution_id, country_id, household_id, status) values ($1,$2,$3,'waiting') returning id`, [d, gz, hh]))[0]!.id;
          if (purpose === 'distribution_reminder') {
            await admin(`update outbox_messages set vars = $2::jsonb where id = $1`, [m.id, JSON.stringify({ distributionId: d, recipientId: r, scheduleVersion: '1', reminderDate: '2099-03-08', distributionDate: '2099-03-10', locationId: loc })]);
          }
        }
        expect(await sendEmail(deps(), m.id)).toBe('sent');
        return sender.sent.at(-1)!;
      };
      const a = await send(purpose === 'distribution_reminder' ? [hidden] : [hidden, open], `${real[lang]} 2099`);
      for (const part of [a.subject, a.text, a.html]) for (const name of [real.ar, real.en]) expect(part).not.toContain(name);
      expect(a.text).toContain(shown[lang]);
      expect(a.html).toContain(shown[lang]);
      const b = purpose === 'distribution_reminder' ? await send([open], 'T') : a;
      expect(b.text).toContain(plain[lang]);
    });

    it('an invitation goes with its own consent and link; a held one is not shown as sent; a cancelled one is not sent', async () => {
      sender = new FakeSender();
      await on();
      const invite = async (channels = '{email}') => {
        const id = randomUUID();
        await admin(`insert into invitations (id, country_id, name, email, language, token_hash, token_ciphertext, expires_at) values ($1,$2,'Mona Ali','mona@example.org','en',sha256($3::bytea),$3::bytea,'2099-01-15T12:00:00Z')`, [id, gz, `tp1.INV${id}`]);
        await admin(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version, recorded_by) values ($1,'{invitation}',$2,'invitation_only','v',(select id from users where is_system limit 1))`, [id, channels]);
        const box = (await admin<{ id: string }>(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, email, invitation_id)
          values ($1,'email','household','invitation',$2::jsonb,'queued','invitation',$3,'en','email','mona@example.org',$4) returning id`, [`k:${id}`, JSON.stringify({ linkRef: `invitation:${id}` }), gz, id]))[0]!.id;
        return { id, box, status: async () => (await admin<{ status: string }>(`select status from invitations where id = $1`, [id]))[0]!.status };
      };
      const a = await invite();
      await setSettings({ messagingPaused: true });
      await sendEmail(deps(), a.box);
      expect(await a.status()).toBe('queued');
      await setSettings({ messagingPaused: false });
      await admin(`update outbox_messages set not_before = null where id = $1`, [a.box]);
      expect(await sendEmail(deps(), a.box)).toBe('sent');
      expect(await a.status()).toBe('sent');
      expect(sender.sent[0]!.text).toContain('barakatuh Mona,');
      expect(sender.sent[0]!.text).toContain('works until 15 Jan 2099.');
      expect(sender.sent[0]!.text).toContain(`https://bms.example.org/apply/i#tp1.INV${a.id}`);
      const b = await invite();
      await admin(`update invitations set status = 'cancelled', cancel_reason = 'test' where id = $1`, [b.id]);
      await sendEmail(deps(), b.box);
      expect(await state(b.box)).toMatchObject({ status: 'suppressed', suppress_reason: 'invitation_closed' });
      const c = await invite('{whatsapp}');
      await sendEmail(deps(), c.box);
      expect(await state(c.box)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
    });
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { BudgetService } from './budget.service';
import { ConsentService } from './consent.service';
import { OutboxService } from './outbox.service';

type H = Awaited<ReturnType<typeof startHarness>>;
const WA = { sid: 'XEwa', kind: 'whatsapp', address: '+970590000001' };
const SMS = { sid: 'PNsms', kind: 'sms_number', address: '+970590000002' };

describe('family message outbox', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let staffId: string;
  let svc: OutboxService;
  let budget: BudgetService;
  const consent = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz, eg], requestId: 'r' });
  const run = <T>(fn: Parameters<typeof withTx<T>>[1]) => withTx(ctx(), fn);
  let n = 0;
  let k = 0;
  const key = () => `test:${++k}:${randomUUID()}`;
  const setSettings = (country: string, settings: Record<string, unknown>) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [country, JSON.stringify(settings)]);
  const unpause = async () => {
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    await setSettings(gz, { messagingPaused: false });
  };

  const person = async (country = gz, lang = 'ar') => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff',$2) returning id`, [country, lang]);
    const p = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [country, hh!.id, `Amal ${randomUUID().slice(0, 6)}`]))[0]!.id;
    return { householdId: hh!.id, personId: p };
  };
  const phone = async (personId: string, country = gz) => {
    const e164 = `+97059${String(++n).padStart(7, '0')}`;
    const id = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, personId, id]);
    return { id, e164 };
  };
  const grant = (personId: string, phoneId: string, purposes: Array<'application_updates' | 'digital_id' | 'invitation'>, channels: Array<'whatsapp' | 'sms'>) =>
    run((tx) => consent.record(tx, { personId, contact: { phoneNumberId: phoneId }, status: 'granted', purposes, channels, source: 'staff_recorded', recordedBy: staffId }));
  const queue = (p: { householdId: string; personId: string }, o: Record<string, unknown> = {}) =>
    run((tx) => svc.queueHouseholdMessage(tx, { purpose: 'application_received', ...p, idempotencyKey: key(), trigger: 'application:1', ...o }));
  const row = async (id: string) => (await h.admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const jobs = async (id: string) => Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'send-household-message' and data->>'outboxId' = $1`, [id]))[0]!.c);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    staffId = (await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']])).id;
    svc = h.app.get(OutboxService);
    budget = h.app.get(BudgetService);
    // a WhatsApp sender, an approved template and a mapping for application_received in both languages, for Gaza
    await h.admin(`insert into twilio_senders (sid, kind, address) values ($1,$2,$3), ($4,$5,$6)`, [WA.sid, WA.kind, WA.address, SMS.sid, SMS.kind, SMS.address]);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','recv','ar','{}','approved'), ('HXbad','recv_bad','ar','{}','pending')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,$2,$3)`, [gz, WA.sid, SMS.sid]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'application_received','ar','HXok'), ($1,'application_received','en','HXok'), ($1,'approval_digital_id','ar','HXbad'), ($1,'invitation','ar','HXok')`, [gz]);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    svc.now = () => new Date('2026-12-17T10:00:00Z'); // 12:00 in Gaza
    await h.admin(`update messaging_config set global_paused = true, global_budget_micros = null where id = 1`);
    await h.admin(`update countries set settings = settings - 'messagingPaused' - 'monthlyBudgetUsd' - 'warnPercent' - 'quietStart' - 'quietEnd' where id = any($1)`, [[gz, eg]]);
    await h.admin(`delete from messaging_type_settings`);
    await h.admin(`delete from messaging_budget_months`);
    h.twilio.accept();
  });

  it('no consent for the purpose -> suppressed no_consent, Twilio not called', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['digital_id'], ['whatsapp', 'sms']); // not application_updates
    const r = await queue(p);
    expect(r).toMatchObject({ status: 'suppressed', reason: 'no_consent' });
    expect(await row(r.outboxId)).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent', household_id: p.householdId });
    expect(await jobs(r.outboxId)).toBe(0);
    expect(h.twilio.sent).toHaveLength(0);
  });

  it('a person with no phone contact -> suppressed no_contact', async () => {
    const p = await person();
    expect(await queue(p)).toMatchObject({ status: 'suppressed', reason: 'no_contact' });
  });

  it('a disabled type -> suppressed type_disabled; no mapping -> no_mapping', async () => {
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates', 'digital_id'], ['whatsapp']);
    await h.admin(`insert into messaging_type_settings (country_id, purpose, enabled) values ($1,'application_received',false)`, [gz]);
    expect(await queue(p)).toMatchObject({ status: 'suppressed', reason: 'type_disabled' });
    await h.admin(`delete from messaging_type_settings`);
    // a 4c type is off until switched on (call 1)
    expect(await queue(p, { purpose: 'waiting_list' })).toMatchObject({ status: 'suppressed', reason: 'type_disabled' });
    await h.admin(`insert into messaging_type_settings (country_id, purpose, enabled) values ($1,'waiting_list',true)`, [gz]);
    expect(await queue(p, { purpose: 'waiting_list' })).toMatchObject({ status: 'suppressed', reason: 'no_mapping' });
  });

  it('global_paused (the default) holds the row queued with hold_reason paused and no job; with the global switch off it queues the job (a country is not paused unless paused)', async () => {
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    const held = await queue(p);
    expect(held.status).toBe('queued');
    expect(await row(held.outboxId)).toMatchObject({ status: 'queued', hold_reason: 'paused', channel: 'whatsapp', not_before: null });
    expect(await jobs(held.outboxId)).toBe(0);

    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    const open = await queue(p); // messagingPaused defaults to false: the global switch is the one kill switch
    expect(await row(open.outboxId)).toMatchObject({ status: 'queued', hold_reason: null, not_before: null });
    expect(await jobs(open.outboxId)).toBe(1);
  });

  it('a locked country holds a new message like a pause: queued, hold_reason paused, no job', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      const held = await queue(p);
      expect(await row(held.outboxId)).toMatchObject({ status: 'queued', hold_reason: 'paused', not_before: null });
      expect(await jobs(held.outboxId)).toBe(0);
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
    expect(await jobs((await queue(p)).outboxId)).toBe(1);
  });

  it('WhatsApp is tried first, then SMS', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['sms']);
    expect((await row((await queue(p)).outboxId)).channel).toBe('sms');
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    expect((await row((await queue(p)).outboxId)).channel).toBe('whatsapp');
    expect((await row((await queue(p, { channel: 'sms' })).outboxId)).channel).toBe('sms');
  });

  it('22:30 Asia/Gaza -> not_before 07:00 next day local, and no job yet', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    svc.now = () => new Date('2026-12-17T20:30:00Z'); // 22:30 in Gaza (UTC+2)
    const r = await queue(p);
    const out = await row(r.outboxId);
    expect(new Date(out.not_before).toISOString()).toBe('2026-12-18T05:00:00.000Z'); // 07:00 Gaza
    expect(out.hold_reason).toBeNull();
    expect(await jobs(r.outboxId)).toBe(0);
  });

  it('the type timing next_morning waits for 09:00 local', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    await h.admin(`insert into messaging_type_settings (country_id, purpose, timing) values ($1,'application_received','next_morning')`, [gz]);
    const r = await queue(p);
    expect(new Date((await row(r.outboxId)).not_before).toISOString()).toBe('2026-12-18T07:00:00.000Z');
  });

  it('the same idempotency key twice -> one row', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates'], ['whatsapp']);
    const idempotencyKey = key();
    const a = await queue(p, { idempotencyKey });
    const b = await queue(p, { idempotencyKey });
    expect(b).toEqual(a);
    expect(await h.admin(`select 1 from outbox_messages where idempotency_key = $1`, [idempotencyKey])).toHaveLength(1);
    expect(await jobs(a.outboxId)).toBe(1);
  });

  it('template not approved -> suppressed template_not_approved and one Needs review item', async () => {
    await unpause();
    const p = await person();
    const ph = await phone(p.personId);
    await grant(p.personId, ph.id, ['application_updates', 'digital_id'], ['whatsapp']);
    const r = await queue(p, { purpose: 'approval_digital_id' });
    expect(r).toMatchObject({ status: 'suppressed', reason: 'template_not_approved' });
    await queue(p, { purpose: 'approval_digital_id' });
    const items = await h.admin<{ kind: string; status: string }>(`select kind, status from review_items where household_id = $1`, [p.householdId]);
    expect(items).toEqual([{ kind: 'message_problem', status: 'open' }]);
  });

  describe('budget', () => {
    const reserveOnce = (micros: number, log?: (l: Record<string, unknown>) => void) => run((tx) => budget.reserve(tx, gz, micros, { log }));

    it('two concurrent reservations that together exceed the limit -> exactly one succeeds', async () => {
      await setSettings(gz, { monthlyBudgetUsd: 0.000015 }); // 15 micro-dollars
      const results = await Promise.all([reserveOnce(10), reserveOnce(10)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await h.admin<{ r: string }>(`select reserved_micros::text r from messaging_budget_months where country_id = $1`, [gz]))[0]!.r).toBe('10');
    });

    it('a global limit refuses too, and gives the country reservation back', async () => {
      await h.admin(`update messaging_config set global_budget_micros = 5 where id = 1`);
      expect(await reserveOnce(10)).toBe(false);
      expect(await h.admin(`select 1 from messaging_budget_months where reserved_micros > 0`)).toHaveLength(0);
    });

    it('no limit set -> unlimited', async () => {
      expect(await reserveOnce(1_000_000_000)).toBe(true);
    });

    it('warns once per month at warnPercent: one audit entry and one log metric', async () => {
      await setSettings(gz, { monthlyBudgetUsd: 0.0001, warnPercent: 80 }); // 100 micro-dollars, warn at 80
      const logs: Array<Record<string, unknown>> = [];
      const before = (await h.admin<{ c: string }>(`select count(*) c from audit_log where action = 'messaging_budget_warning'`))[0]!.c;
      expect(await reserveOnce(50, (l) => logs.push(l))).toBe(true);
      expect(logs).toHaveLength(0);
      expect(await reserveOnce(35, (l) => logs.push(l))).toBe(true); // 85%
      expect(await reserveOnce(5, (l) => logs.push(l))).toBe(true); // 90%: already warned
      expect(logs).toEqual([expect.objectContaining({ metric: 'messaging_budget_warning', warnPercent: 80, limitMicros: 100, usedMicros: 85 })]);
      const after = (await h.admin<{ c: string }>(`select count(*) c from audit_log where action = 'messaging_budget_warning'`))[0]!.c;
      expect(Number(after) - Number(before)).toBe(1);
    });
  });

  describe('invitations', () => {
    const invitation = async (o: { phone?: boolean; consent?: { purposes: string[]; channels: string[] } | null; status?: string; expires?: string } = {}) => {
      const phoneId = o.phone === false ? null : (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97058${String(++n).padStart(7, '0')}`]))[0]!.id;
      const email = phoneId ? null : 'a@example.org';
      const id = (await h.admin<{ id: string }>(
        `insert into invitations (country_id, name, phone_number_id, email, language, token_hash, status, expires_at, cancel_reason)
         values ($1,'Family',$2,$3,'ar',$4,$5,$6::timestamptz,$7) returning id`,
        [gz, phoneId, email, randomBytes(32), o.status ?? 'sent', o.expires ?? '2027-01-17T00:00:00Z', o.status === 'cancelled' ? 'mistake' : null]))[0]!.id;
      if (o.consent !== null) {
        const c = o.consent ?? { purposes: ['invitation'], channels: ['whatsapp'] };
        await h.admin(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version) values ($1,$2,$3,'invitation_only','v1')`, [id, c.purposes, c.channels]);
      }
      return id;
    };
    const q = (invitationId: string) => run((tx) => svc.queueInvitationMessage(tx, { invitationId, idempotencyKey: key() }));

    it('checks the consent stored on the invitation and the row has no household or person', async () => {
      await unpause();
      const r = await q(await invitation());
      expect(r.status).toBe('queued');
      expect(await row(r.outboxId)).toMatchObject({ purpose: 'invitation', household_id: null, person_id: null, channel: 'whatsapp', status: 'queued', hold_reason: null });
      expect(await jobs(r.outboxId)).toBe(1);
    });

    it('an invitation without the consent, a closed one, and one with only an email are suppressed', async () => {
      await unpause();
      expect(await q(await invitation({ consent: null }))).toMatchObject({ status: 'suppressed', reason: 'no_consent' });
      expect(await q(await invitation({ consent: { purposes: ['application_updates'], channels: ['whatsapp'] } }))).toMatchObject({ reason: 'no_consent' });
      expect(await q(await invitation({ status: 'cancelled' }))).toMatchObject({ reason: 'invitation_closed' });
      expect(await q(await invitation({ phone: false }))).toMatchObject({ reason: 'no_contact' });
    });
  });

  describe('test message', () => {
    let admin: Awaited<ReturnType<H['login']>>;
    let caseWorker: Awaited<ReturnType<H['login']>>;
    beforeAll(async () => {
      admin = await h.login(await h.newUser([[gz, 'system_admin']]));
      caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    });
    const body = (o: Record<string, unknown> = {}) => ({ number: '+970590000009', countryId: gz, purpose: 'application_received', channel: 'whatsapp', confirm: true, ...o });

    it('is refused without confirm: true, writes nothing, and says why', async () => {
      const before = (await h.admin<{ c: string }>(`select count(*) c from outbox_messages`))[0]!.c;
      const res = await h.post('/api/messaging/settings/test-message', admin, body({ confirm: undefined }));
      expect(res.status).toBe(422);
      expect(res.body.error).toBe('confirm_required');
      expect((await h.post('/api/messaging/settings/test-message', admin, body({ confirm: false }))).body.error).toBe('confirm_required');
      expect((await h.admin<{ c: string }>(`select count(*) c from outbox_messages`))[0]!.c).toBe(before);
    });

    it('needs the messaging_settings permission', async () => {
      expect((await h.post('/api/messaging/settings/test-message', caseWorker, body())).status).toBe(403);
    });

    it('goes through the outbox as a staff row, held while paused, with no consent check', async () => {
      const res = await h.post('/api/messaging/settings/test-message', admin, body());
      expect(res.status).toBe(200);
      expect(res.body.held).toBe(true);
      const out = await row(res.body.outboxId);
      expect(out).toMatchObject({ recipient_kind: 'staff', template: 'test_message', status: 'queued', hold_reason: 'paused', household_id: null, country_id: gz, channel: 'whatsapp', language: 'ar' });
      expect(await jobs(res.body.outboxId)).toBe(0);
      expect(JSON.stringify(await h.admin(`select context from audit_log where action = 'messaging_test_message' order by id desc limit 1`))).not.toContain('970590000009');
    });

    it('with sending on, queues the send job; a purpose with no usable template is refused with the reason', async () => {
      await unpause();
      const ok = await h.post('/api/messaging/settings/test-message', admin, body());
      expect(ok.body.held).toBe(false);
      expect(await jobs(ok.body.outboxId)).toBe(1);
      const bad = await h.post('/api/messaging/settings/test-message', admin, body({ purpose: 'approval_digital_id' }));
      expect(bad.status).toBe(422);
      expect(bad.body).toMatchObject({ error: 'test_message_unusable', params: { reason: 'template_not_approved' } });
    });
  });
});

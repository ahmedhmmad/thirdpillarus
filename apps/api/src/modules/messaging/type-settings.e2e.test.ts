import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decisionKey, decisionPrefix } from '@bms/shared';
import { startHarness } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { OutboxService } from './outbox.service';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('message types API (Phase 4c)', () => {
  let h: H;
  let gz: string;
  let admin: Awaited<ReturnType<H['login']>>;
  let adminId: string;
  let svc: OutboxService;
  const types = () => h.get(`/api/messaging/types?countryId=${gz}`, admin);
  const put = (body: object, who = admin) => h.put('/api/messaging/types', who, { countryId: gz, ...body });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const u = await h.newUser([[gz, 'system_admin']]);
    adminId = u.id;
    admin = await h.login(u);
    svc = h.app.get(OutboxService);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXwait','wait','ar','{}','approved')`);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`delete from messaging_type_settings`);
    await h.admin(`delete from messaging_mappings`);
  });

  it('GET on a fresh country returns all 7 types; the four 4c ones are off; templateMapped follows the mappings', async () => {
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'waiting_list','en','HXwait')`, [gz]);
    const res = await types().expect(200);
    expect(res.body).toHaveLength(7);
    const by = Object.fromEntries((res.body as Array<{ purpose: string }>).map((r) => [r.purpose, r]));
    expect(by.invitation).toEqual({ purpose: 'invitation', enabled: true, timing: 'immediate', templateMapped: false, byEmail: false });
    expect(by.not_approved).toEqual({ purpose: 'not_approved', enabled: false, timing: 'next_morning', templateMapped: false, byEmail: false });
    expect(by.waiting_list).toMatchObject({ enabled: false, timing: 'immediate', templateMapped: true });
    expect(by.distribution_reminder).toEqual({ purpose: 'distribution_reminder', enabled: false, timing: 'immediate', repeat: 'none', templateMapped: false, byEmail: false });
    for (const p of ['waiting_list', 'not_approved', 'additional_document', 'distribution_reminder']) expect(by[p]).toMatchObject({ enabled: false });
  });

  it('PUT saves a type, audited messaging_type_changed, and GET shows it', async () => {
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'distribution_reminder','ar','HXwait')`, [gz]);
    const res = await put({ purpose: 'distribution_reminder', enabled: true, timing: 'd3', repeat: 'late' }).expect(200);
    expect(res.body.find((r: { purpose: string }) => r.purpose === 'distribution_reminder')).toEqual({ purpose: 'distribution_reminder', enabled: true, timing: 'd3', repeat: 'late', templateMapped: true, byEmail: false });
    const audit = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'messaging_type_changed' order by id desc limit 1`);
    expect(audit[0]!.context).toMatchObject({ countryId: gz, purpose: 'distribution_reminder', enabled: true, timing: 'd3', repeat: 'late' });
    // switching a type off needs no template
    await put({ purpose: 'not_approved', enabled: false, timing: 'immediate' }).expect(200);
  });

  it('a timing the type does not offer is 422 timing_not_allowed, with the allowed ones', async () => {
    const res = await put({ purpose: 'waiting_list', enabled: false, timing: 'd7' }).expect(422);
    expect(res.body).toMatchObject({ error: 'timing_not_allowed', params: { allowed: ['immediate', 'next_morning'] } });
  });

  it('a repeat on a type other than the reminder is 422 repeat_not_allowed', async () => {
    expect((await put({ purpose: 'waiting_list', enabled: false, timing: 'immediate', repeat: 'day' }).expect(422)).body).toMatchObject({ error: 'repeat_not_allowed' });
  });

  it('switching a type on with no template mapped is 422 template_not_mapped and saves nothing', async () => {
    const res = await put({ purpose: 'waiting_list', enabled: true, timing: 'immediate' }).expect(422);
    expect(res.body).toMatchObject({ error: 'template_not_mapped', params: { purpose: 'waiting_list' } });
    expect(await h.admin(`select * from messaging_type_settings`)).toEqual([]);
  });

  it('a type with no template can be switched on once the country sends it by email; the document request cannot', async () => {
    const settings = (on: boolean) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify({ familyEmailAllowed: on, familyEmailWordingApproved: on })]);
    await h.admin(`delete from messaging_mappings where country_id = $1 and purpose in ('waiting_list', 'additional_document')`, [gz]);
    await settings(true);
    try {
      const on = await put({ countryId: gz, purpose: 'waiting_list', enabled: true, timing: 'immediate' }).expect(200);
      expect(on.body.find((t: { purpose: string }) => t.purpose === 'waiting_list')).toMatchObject({ enabled: true, templateMapped: false, byEmail: true });
      expect((await put({ countryId: gz, purpose: 'additional_document', enabled: true, timing: 'immediate' }).expect(422)).body.error).toBe('template_not_mapped');
    } finally {
      await settings(false);
      await h.admin(`delete from messaging_type_settings where country_id = $1 and purpose = 'waiting_list'`, [gz]);
    }
  });

  it('without messaging_settings, GET and PUT are 403', async () => {
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    expect((await put({ purpose: 'waiting_list', enabled: false, timing: 'immediate' }, viewer).expect(403)).body).toMatchObject({ error: 'permission_denied' });
    await h.get(`/api/messaging/types?countryId=${gz}`, viewer).expect(403);
    expect(await h.admin(`select * from messaging_type_settings`)).toEqual([]);
  });

  describe('cancelUnsent', () => {
    const ctx = () => ({ userId: adminId, countryIds: [gz], requestId: 'r' });
    let fam: { hh: string; person: string; phone: string };
    beforeAll(async () => {
      const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]))[0]!.id;
      const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Amal','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
      const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970599100070') returning id`))[0]!.id;
      fam = { hh, person, phone };
    });
    const insert = async (key: string) => (await h.admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id)
       values ($1,'whatsapp','household','not_approved','{}','queued','not_approved',$2,'ar','phone',$3,$4,$5) returning id`,
      [key, gz, fam.phone, fam.hh, fam.person]))[0]!.id;
    /** The worker's claim, as send-household-message.ts runs it. */
    const claim = (id: string) => h.admin(`update outbox_messages set status = 'processing', claimed_at = clock_timestamp() where id = $1 and status = 'queued' returning id`, [id]);
    const row = async (id: string) => (await h.admin<{ status: string; suppress_reason: string | null }>(`select status, suppress_reason from outbox_messages where id = $1`, [id]))[0]!;

    it('cancels only queued rows under the prefix, with the reason', async () => {
      const item = randomUUID();
      const a = await insert(decisionKey(item, 1, 'not_approved'));
      const other = await insert(decisionKey(randomUUID(), 1, 'not_approved'));
      expect(await withTx(ctx(), (tx) => svc.cancelUnsent(tx, decisionPrefix(item), 'decision_undone'))).toBe(1);
      expect(await row(a)).toEqual({ status: 'suppressed', suppress_reason: 'decision_undone' });
      expect((await row(other)).status).toBe('queued');
    });

    it('race: a cancel after the claim returns 0 and the row goes on; a claim after the cancel finds nothing', async () => {
      const item = randomUUID();
      const sent = await insert(decisionKey(item, 1, 'not_approved'));
      expect(await claim(sent)).toHaveLength(1);
      expect(await withTx(ctx(), (tx) => svc.cancelUnsent(tx, decisionPrefix(item), 'decision_undone'))).toBe(0);
      expect((await row(sent)).status).toBe('processing'); // the worker owns it and sends it

      const item2 = randomUUID();
      const cancelled = await insert(decisionKey(item2, 1, 'not_approved'));
      expect(await withTx(ctx(), (tx) => svc.cancelUnsent(tx, decisionPrefix(item2), 'decision_undone'))).toBe(1);
      expect(await claim(cancelled)).toHaveLength(0);
    });
  });
});

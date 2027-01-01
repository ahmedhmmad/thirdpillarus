import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { nextMorning } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { ConsentService } from '../messaging/consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MEETING = { date: '2026-12-11', method: 'in_person' };

describe('waiting list and not approved messages (4c task 3)', () => {
  let h: H;
  let gz: string;
  let tz: string;
  let staffId: string;
  let mgr: Session;
  let programId: string;
  let n = 0;
  const consent = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz], requestId: 'r' });
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz).set('Idempotency-Key', randomUUID());
  const deny = (itemId: string) => inGz(h.post(`/api/review/${itemId}/decision`, mgr, { decision: 'deny', reason: 'criteria' }));
  const waitingList = (itemId: string) => inGz(h.post(`/api/review/${itemId}/decision`, mgr, { decision: 'waiting_list', programIds: [programId], meeting: MEETING }));
  const undo = (itemId: string) => inGz(h.post(`/api/review/${itemId}/undo`, mgr, {}));
  const reopen = (householdId: string) => inGz(h.post(`/api/households/${householdId}/application/reopen`, mgr, {}));
  const outbox = (householdId: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1 order by created_at, id`, [householdId]);
  const typeOn = (purpose: string, timing: string) =>
    h.admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,$2,true,$3) on conflict (country_id, purpose) do update set enabled = true, timing = excluded.timing`, [gz, purpose, timing]);

  async function pending(o: { headDeceased?: boolean } = {}) {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'pending_review','two_parents','staff','ar') returning id`, [gz]);
    const householdId = x!.id;
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, deceased) values ($1,$2,'head',$3,'1980-01-01','male',$4) returning id`, [gz, householdId, `Head ${++n}`, o.headDeceased === true]);
    const [ph] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97056${String(n).padStart(7, '0')}`]);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, ph!.id]);
    await withTx(ctx(), (tx) => consent.record(tx, { personId: p!.id, contact: { phoneNumberId: ph!.id }, status: 'granted', purposes: ['application_updates'], channels: ['whatsapp'], source: 'staff_recorded', recordedBy: staffId }));
    const [item] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, householdId]);
    return { householdId, head: p!.id, itemId: item!.id };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    tz = (await h.admin<{ time_zone: string }>(`select time_zone from countries where id = $1`, [gz]))[0]!.time_zone;
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    mgr = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    await h.admin(`insert into twilio_senders (sid, kind, address) values ('XEwa3','whatsapp','+970590000031'), ('PNsms3','sms_number','+970590000032')`);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXdec','decision','ar','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa3','PNsms3')`, [gz]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'waiting_list','ar','HXdec'), ($1,'not_approved','ar','HXdec')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00' })]);
    await h.admin(`delete from messaging_type_settings`);
  });

  it('deny (enabled) -> one not_approved row for the head, key decision:<id>:1:not_approved, not_before = nextMorning', async () => {
    await typeOn('not_approved', 'next_morning');
    const f = await pending();
    const before = new Date();
    await deny(f.itemId).expect(201);
    const rows = await outbox(f.householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'not_approved', person_id: f.head, status: 'queued', idempotency_key: `decision:${f.itemId}:1:not_approved` });
    expect((rows[0]!.not_before as Date).toISOString()).toBe(nextMorning(before, tz).toISOString());
  });

  it('waiting list -> one row at the configured timing', async () => {
    await typeOn('waiting_list', 'immediate');
    const f = await pending();
    await waitingList(f.itemId).expect(201);
    const rows = await outbox(f.householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'waiting_list', status: 'queued', not_before: null, idempotency_key: `decision:${f.itemId}:1:waiting_list` });
    expect(Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'send-household-message' and data->>'outboxId' = $1`, [rows[0]!.id]))[0]!.c)).toBe(1);
  });

  it('purpose off (the 4c default) -> no row, and the decision succeeds', async () => {
    const f = await pending();
    expect((await deny(f.itemId).expect(201)).body.household.status).toBe('denied');
    expect(await outbox(f.householdId)).toHaveLength(0);
  });

  it('deny then undo -> the row is suppressed decision_undone', async () => {
    await typeOn('not_approved', 'next_morning');
    const f = await pending();
    await deny(f.itemId).expect(201);
    await undo(f.itemId).expect(201);
    expect(await outbox(f.householdId)).toMatchObject([{ status: 'suppressed', suppress_reason: 'decision_undone', hold_reason: null }]);
  });

  it('deny, undo, deny -> only the :3:not_approved row is live; exactly one message goes', async () => {
    await typeOn('not_approved', 'immediate');
    const f = await pending();
    await deny(f.itemId).expect(201);
    await undo(f.itemId).expect(201);
    await deny(f.itemId).expect(201);
    const rows = await outbox(f.householdId);
    expect(rows.map((r) => [r.idempotency_key, r.status])).toEqual([
      [`decision:${f.itemId}:1:not_approved`, 'suppressed'],
      [`decision:${f.itemId}:3:not_approved`, 'queued'],
    ]);
    const live = rows.filter((r) => r.status === 'queued');
    expect(live).toHaveLength(1);
  });

  it('by email too: where the wording is approved, one of each; undo cancels both; without email consent none', async () => {
    await typeOn('not_approved', 'next_morning');
    const mailTo = (personId: string) => withTx(ctx(), (tx) => consent.record(tx, { personId, contact: { email: 'dec@example.org' }, status: 'granted', purposes: ['application_updates'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
    const settings = (s: object) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify(s)]);
    try {
      await settings({ familyEmailAllowed: true, familyEmailWordingApproved: false });
      const early = await pending();
      await mailTo(early.head);
      await deny(early.itemId).expect(201);
      expect((await outbox(early.householdId)).map((r) => r.channel)).toEqual(['whatsapp']); // not signed off yet

      await settings({ familyEmailWordingApproved: true });
      const f = await pending();
      await mailTo(f.head);
      await deny(f.itemId).expect(201);
      const rows = await outbox(f.householdId);
      expect(rows.map((r) => r.channel).sort()).toEqual(['email', 'whatsapp']);
      const mail = rows.find((r) => r.channel === 'email')!;
      expect(mail).toMatchObject({ status: 'queued', email: 'dec@example.org', purpose: 'not_approved', idempotency_key: `decision:${f.itemId}:1:not_approved:email`, vars: {} });
      expect(mail.not_before).not.toBeNull();
      await undo(f.itemId).expect(201);
      expect((await outbox(f.householdId)).every((r) => r.status === 'suppressed' && r.suppress_reason === 'decision_undone')).toBe(true);

      const plain = await pending();
      await deny(plain.itemId).expect(201);
      expect((await outbox(plain.householdId)).map((r) => r.channel)).toEqual(['whatsapp']);
    } finally {
      await settings({ familyEmailAllowed: false, familyEmailWordingApproved: false });
    }
  });

  it('undo after the message was sent -> the undo still works, the sent row is left as it is', async () => {
    await typeOn('not_approved', 'immediate');
    const f = await pending();
    await deny(f.itemId).expect(201);
    await h.admin(`update outbox_messages set status = 'sent' where household_id = $1`, [f.householdId]);
    expect((await undo(f.itemId).expect(201)).body.household.status).toBe('pending_review');
    expect(await outbox(f.householdId)).toMatchObject([{ status: 'sent' }]);
  });

  it('reviewing again cancels an unsent waiting-list message and leaves a sent one', async () => {
    await typeOn('waiting_list', 'next_morning');
    const [unsent, sent] = [await pending(), await pending()];
    for (const f of [unsent, sent]) await waitingList(f.itemId).expect(201);
    await h.admin(`update outbox_messages set status = 'sent' where household_id = $1`, [sent.householdId]);
    for (const f of [unsent, sent]) await reopen(f.householdId).expect(201);
    expect(await outbox(unsent.householdId)).toMatchObject([{ status: 'suppressed', suppress_reason: 'decision_undone' }]);
    expect(await outbox(sent.householdId)).toMatchObject([{ status: 'sent', suppress_reason: null }]);
  });

  it('waitlisted a second time uses the new item in its key', async () => {
    await typeOn('waiting_list', 'immediate');
    const f = await pending();
    await waitingList(f.itemId).expect(201);
    const again = (await reopen(f.householdId).expect(201)).body.id as string;
    await waitingList(again).expect(201);
    expect((await outbox(f.householdId)).map((r) => [r.idempotency_key, r.status])).toEqual([
      [`decision:${f.itemId}:1:waiting_list`, 'suppressed'],
      [`decision:${again}:1:waiting_list`, 'queued'],
    ]);
  });

  it('no living head -> no row, the decision succeeds, a message_problem opens when the purpose is on', async () => {
    const off = await pending({ headDeceased: true });
    await deny(off.itemId).expect(201);
    expect(await outbox(off.householdId)).toHaveLength(0);
    expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem'`, [off.householdId])).toHaveLength(0);

    await typeOn('not_approved', 'next_morning');
    const on = await pending({ headDeceased: true });
    expect((await deny(on.itemId).expect(201)).body.household.status).toBe('denied');
    expect(await outbox(on.householdId)).toHaveLength(0);
    expect(await h.admin(`select status from review_items where household_id = $1 and kind = 'message_problem'`, [on.householdId])).toEqual([{ status: 'open' }]);
  });
});

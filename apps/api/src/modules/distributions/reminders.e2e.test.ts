import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { ConsentService } from '../messaging/consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('distribution reminders (4c task 5)', () => {
  let h: H;
  let gz: string;
  let staffId: string;
  let worker: Session;
  let manager: Session;
  let programId: string;
  let locationId: string;
  let n = 0;
  const consent = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz], requestId: 'r' });
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: '2099-03-10', locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as { id: string };
  const add = (d: string, ids: string[]) => idem(inC(h.post(`/api/distributions/${d}/recipients`, worker, { ids }))).expect(201);
  const patch = (d: string, body: object) => inC(h.patch(`/api/distributions/${d}`, manager, body)).expect(200);
  const rows = (d: string) => h.admin<Row>(`select * from outbox_messages where left(idempotency_key, length($1)) = $1 order by idempotency_key`, [`remind:${d}:`]);
  const live = async (d: string) => (await rows(d)).filter((r) => r.status === 'queued');
  const recipientOf = async (d: string, hh: string) => (await h.admin<{ id: string }>(`select id from distribution_recipients where distribution_id = $1 and household_id = $2`, [d, hh]))[0]!.id;

  async function family(o: { phone?: boolean } = {}) {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','two_parents','staff','ar',$2) returning id`, [gz, `RM-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','male') returning id`, [gz, x!.id, `Rem ${++n}`]);
    if (o.phone !== false) {
      const [ph] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97056${String(n).padStart(7, '0')}`]);
      await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, ph!.id]);
      await withTx(ctx(), (tx) => consent.record(tx, { personId: p!.id, contact: { phoneNumberId: ph!.id }, status: 'granted', purposes: ['distribution_reminders'], channels: ['whatsapp'], source: 'staff_recorded', recordedBy: staffId }));
    }
    return { householdId: x!.id, personId: p!.id };
  }
  const setting = (timing: string, repeat: string) => h.admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing, repeat) values ($1,'distribution_reminder',true,$2,$3)
    on conflict (country_id, purpose) do update set enabled = true, timing = excluded.timing, repeat = excluded.repeat`, [gz, timing, repeat]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
    await h.admin(`insert into twilio_senders (sid, kind, address) values ('XEwa5','whatsapp','+970590000051'), ('PNsms5','sms_number','+970590000052')`);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXrem','distribution_reminder','ar','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa5','PNsms5')`, [gz]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'distribution_reminder','ar','HXrem')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00' })]);
    await setting('d2', 'day');
  });

  it('scheduling queues one row per waiting recipient per date, at 09:00 local, with the internal fields', async () => {
    const d = await dist({ status: 'pending' });
    const a = await family(), b = await family();
    await add(d.id, [a.householdId, b.householdId]);
    expect(await rows(d.id)).toHaveLength(0); // pending: nothing yet
    await patch(d.id, { status: 'scheduled' });
    const r = await rows(d.id);
    expect(r).toHaveLength(4);
    const ra = await recipientOf(d.id, a.householdId);
    const mine = r.filter((x) => x.household_id === a.householdId);
    expect(mine.map((x) => x.idempotency_key)).toEqual([`remind:${d.id}:v2:${ra}:2099-03-08`, `remind:${d.id}:v2:${ra}:2099-03-10`]);
    expect(mine[0]).toMatchObject({ status: 'queued', purpose: 'distribution_reminder', person_id: a.personId, vars: { distributionId: d.id, recipientId: ra, scheduleVersion: '2', reminderDate: '2099-03-08' } });
    expect(new Date(mine[0]!.not_before).toISOString()).toBe('2099-03-08T07:00:00.000Z'); // 09:00 in Gaza (UTC+2 in March)
  });

  it('moving the date gives v2 rows only; moving it back gives v3 rows only, with no collision', async () => {
    const d = await dist();
    const f = await family();
    await add(d.id, [f.householdId]);
    expect((await live(d.id)).map((x) => x.idempotency_key)).toEqual([expect.stringContaining(':v1:'), expect.stringContaining(':v1:')]);
    await patch(d.id, { date: '2099-03-20' });
    expect((await live(d.id)).map((x) => x.vars.reminderDate)).toEqual(['2099-03-18', '2099-03-20']);
    expect((await live(d.id)).every((x) => x.vars.scheduleVersion === '2')).toBe(true);
    await patch(d.id, { date: '2099-03-10' });
    const l = await live(d.id);
    expect(l.map((x) => [x.vars.scheduleVersion, x.vars.reminderDate])).toEqual([['3', '2099-03-08'], ['3', '2099-03-10']]);
    const old = (await rows(d.id)).filter((x) => x.status !== 'queued');
    expect(old).toHaveLength(4);
    expect(old.every((x) => x.suppress_reason === 'distribution_changed')).toBe(true);
  });

  it('a change that does not move the reminders (the title) keeps them', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await patch(d.id, { title: 'Renamed' });
    expect((await live(d.id)).every((x) => x.vars.scheduleVersion === '1')).toBe(true);
  });

  it('cancelling the distribution leaves none waiting', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await patch(d.id, { status: 'cancelled' });
    expect(await live(d.id)).toHaveLength(0);
    expect((await rows(d.id)).every((x) => x.suppress_reason === 'distribution_changed')).toBe(true);
  });

  it('close and reopen (an allocation rerun) leave exactly one new set', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await inC(h.post(`/api/distributions/${d.id}/close`, manager, {})).expect(200);
    expect(await live(d.id)).toHaveLength(0);
    await inC(h.post(`/api/distributions/${d.id}/reopen`, manager, { reason: 'A handover was missing a signature' })).expect(200);
    const l = await live(d.id);
    expect(l).toHaveLength(2);
    expect(new Set(l.map((x) => x.vars.scheduleVersion)).size).toBe(1);
    expect(l[0]!.vars.scheduleVersion).toBe('3');
  });

  it('a recipient added later gets its reminders; one removed keeps them for the worker to refuse; one re-added has them again', async () => {
    const d = await dist();
    const a = await family(), b = await family();
    await add(d.id, [a.householdId]);
    await add(d.id, [b.householdId]);
    expect((await live(d.id)).filter((x) => x.household_id === b.householdId)).toHaveLength(2);
    const rb = await recipientOf(d.id, b.householdId);
    await inC(h.del(`/api/distributions/${d.id}/recipients/${rb}`, worker)).expect(200);
    // left queued: the worker refuses them while the recipient is removed (reminder_not_needed, worker test)
    expect((await h.admin<{ status: string }>(`select status from distribution_recipients where id = $1`, [rb]))[0]!.status).toBe('removed');
    expect((await live(d.id)).filter((x) => x.household_id === a.householdId)).toHaveLength(2);
    await add(d.id, [b.householdId]);
    const l = await live(d.id);
    expect(l.filter((x) => x.household_id === b.householdId)).toHaveLength(2);
    expect(l.filter((x) => x.household_id === a.householdId)).toHaveLength(2);
  });

  it('re-adding one recipient after a reminder went out touches no other family and sends nothing twice', async () => {
    const d = await dist();
    const a = await family(), b = await family();
    await add(d.id, [a.householdId, b.householdId]);
    await h.admin(`update outbox_messages set status = 'sent' where left(idempotency_key, length($1)) = $1 and vars->>'reminderDate' = '2099-03-08'`, [`remind:${d.id}:`]);
    const before = await rows(d.id);
    const rb = await recipientOf(d.id, b.householdId);
    await inC(h.del(`/api/distributions/${d.id}/recipients/${rb}`, worker)).expect(200);
    await add(d.id, [b.householdId]);
    const after = await rows(d.id);
    expect(after).toHaveLength(4); // no new rows: no second copy of the sent one, the same key for the restored one
    expect(after.map((x) => [x.id, x.status])).toEqual(before.map((x) => [x.id, x.status]));
    expect((await h.admin<{ v: number }>(`select schedule_version v from distributions where id = $1`, [d.id]))[0]!.v).toBe(1);
  });

  const sentOn = (d: string, day: string) => h.admin(`update outbox_messages set status = 'sent' where left(idempotency_key, length($1)) = $1 and status = 'queued' and vars->>'reminderDate' = $2`, [`remind:${d}:`, day]);
  const liveDays = async (d: string) => (await live(d)).map((x) => [x.vars.reminderDate, x.vars.distributionDate]);

  it('the date moves after a reminder went out: that day gets a corrected reminder', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await sentOn(d.id, '2099-03-08');
    await patch(d.id, { date: '2099-03-08' });
    expect(await liveDays(d.id)).toEqual([['2099-03-06', '2099-03-08'], ['2099-03-08', '2099-03-08']]);
  });

  it('the place changes after a reminder went out: that day gets a corrected reminder', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await sentOn(d.id, '2099-03-08');
    const other = (await inC(h.post('/api/locations', manager, { name: 'Other Hall', address: 'Side St', mapUrl: 'https://maps.google.com/?q=3,4' })).expect(201)).body.id;
    await patch(d.id, { locationId: other });
    const l = await live(d.id);
    expect(l.map((x) => [x.vars.reminderDate, x.vars.locationId])).toEqual([['2099-03-08', other], ['2099-03-10', other]]);
  });

  it('the date moves away and back to what was already said: nothing is re-sent', async () => {
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    await sentOn(d.id, '2099-03-08');
    await patch(d.id, { date: '2099-03-20' });
    await patch(d.id, { date: '2099-03-10' });
    expect(await liveDays(d.id)).toEqual([['2099-03-10', '2099-03-10']]);
  });

  it('more collection days on the day itself do not repeat what a family was already told; another place does', async () => {
    await setting('d1', 'none');
    const day = async (n: number) => (await h.admin<{ d: string }>(`select to_char((now() at time zone c.time_zone)::date + $2::int, 'YYYY-MM-DD') as d from countries c where c.id = $1`, [gz, n]))[0]!.d;
    const [today, tomorrow, yesterday] = [await day(0), await day(1), await day(-1)];
    const d = await dist({ date: today });
    const told = await family();
    await add(d.id, [told.householdId]);
    // the reminder that went out yesterday, for today
    await h.admin(`update outbox_messages set status = 'sent', vars = vars || jsonb_build_object('reminderDate', $2::text) where left(idempotency_key, length($1)) = $1`, [`remind:${d.id}:`, yesterday]);
    const late = (await h.admin<{ x: boolean }>(`select (now() at time zone c.time_zone)::time >= time '21:00' as x from countries c where c.id = $1`, [gz]))[0]!.x;
    const emergency = (b: object) => inC(h.post(`/api/distributions/${d.id}/emergency-edit`, manager, { reason: 'The truck came too late', ...b })).expect(200);
    await emergency({ lateUntil: tomorrow });
    expect(await liveDays(d.id)).toEqual([]);
    const other = (await inC(h.post('/api/locations', manager, { name: 'School', address: 'Side St', mapUrl: 'https://maps.google.com/?q=3,4' })).expect(201)).body.id;
    await emergency({ locationId: other });
    expect(await liveDays(d.id)).toEqual(late ? [] : [[today, today]]);
  });

  it('a family with email consent gets the reminder by email too, at the same time; moving the date cancels both; email alone is no message problem', async () => {
    const settings = (on: boolean) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify({ familyEmailAllowed: on, familyEmailWordingApproved: on })]);
    await settings(true);
    try {
      const both = await family(), only = await family({ phone: false });
      for (const f of [both, only]) {
        await withTx(ctx(), (tx) => consent.record(tx, { personId: f.personId, contact: { email: `r${f.personId}@example.org` }, status: 'granted', purposes: ['distribution_reminders'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
      }
      const d = await dist({ status: 'pending' });
      await add(d.id, [both.householdId, only.householdId]);
      await patch(d.id, { status: 'scheduled' });
      const of = async (hh: string) => (await live(d.id)).filter((r) => r.household_id === hh);
      expect((await of(both.householdId)).map((r) => r.channel).sort()).toEqual(['email', 'email', 'whatsapp', 'whatsapp']);
      expect((await of(only.householdId)).map((r) => r.channel)).toEqual(['email', 'email']);
      const mail = (await of(only.householdId))[0]!;
      expect(new Date(mail.not_before).toISOString()).toBe('2099-03-08T07:00:00.000Z');
      expect(mail.vars).toMatchObject({ distributionId: d.id, reminderDate: '2099-03-08' });
      expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem'`, [only.householdId])).toHaveLength(0);

      // the email of the first day went out: the same reminder again sends the WhatsApp message, not a second email
      await h.admin(`update outbox_messages set status = 'sent' where id = $1`, [(await of(both.householdId)).find((r) => r.channel === 'email')!.id]);
      await patch(d.id, { date: '2099-03-11' });
      expect((await of(only.householdId)).map((r) => r.vars.scheduleVersion)).toEqual(['3', '3']);
      await patch(d.id, { date: '2099-03-10' });
      expect((await of(both.householdId)).map((r) => r.channel).sort()).toEqual(['email', 'whatsapp', 'whatsapp']);
    } finally {
      await settings(false);
    }
  });

  it('type off (the 4c default) -> no rows, and scheduling succeeds', async () => {
    await h.admin(`delete from messaging_type_settings where country_id = $1 and purpose = 'distribution_reminder'`, [gz]);
    const d = await dist();
    await add(d.id, [(await family()).householdId]);
    expect(await rows(d.id)).toHaveLength(0);
  });

  it('a household with no number: the d2 reminder opens message_problem; with only a reminder on the day it does not', async () => {
    const d = await dist();
    const f = await family({ phone: false });
    await add(d.id, [f.householdId]);
    expect((await rows(d.id)).map((x) => x.suppress_reason)).toEqual(['no_contact', 'no_contact']);
    expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem'`, [f.householdId])).toHaveLength(1);

    await setting('immediate', 'none');
    const today = (await h.admin<{ t: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') t`))[0]!.t;
    const late = (await h.admin<{ late: boolean }>(`select (now() at time zone 'Asia/Gaza')::time >= time '21:00' as late`))[0]!.late;
    const g = await family({ phone: false });
    const onDay = await dist({ date: today });
    await add(onDay.id, [g.householdId]);
    expect(await rows(onDay.id)).toHaveLength(late ? 0 : 1);
    expect(await h.admin(`select 1 from review_items where household_id = $1 and kind = 'message_problem'`, [g.householdId])).toHaveLength(0);
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailWithdrawn, resolveConsent, type ConsentEvent } from '@bms/messaging';
import { CHANNELS, CONSENT_PURPOSES, type Channel, type ConsentPurpose } from '@bms/shared';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { withTx } from '../../platform/tx';
import { ConsentService } from './consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;

let seq = 0;
const member = (key: string, o: Record<string, unknown>) => named({ key, nameEn: `${key} consent ${seq}`, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head', ...o });
/** One head with a phone; `messaging` is the head's consent boxes. */
function form(phone: string, messaging?: Record<string, unknown>) {
  seq += 1;
  const members = [member('head', { maritalStatus: 'single', phone })];
  return completeIntake({
    familyType: 'no_children',
    units: [{ key: 'u1', headKey: 'head', members }],
    address: { governorate: 'Gaza', area: 'Rimal' },
    housing: 'renting',
    children: [],
    consent: {
      privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true,
      perPerson: [{ personKey: 'head', agreed: true, ...(messaging ? { messaging } : {}) }],
    },
  }, { country: 'GZ' });
}

describe('messaging consent', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let staffId: string;
  let worker: Session;
  let viewer: Session;
  let intake: Session;
  const svc = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz], requestId: 'r' });
  const run = <T>(fn: Parameters<typeof withTx<T>>[1]) => withTx(ctx(), fn);
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  let n = 0;

  const person = async (country = gz) => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]);
    return (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [country, hh!.id, `P-${randomUUID().slice(0, 6)}`]))[0]!.id;
  };
  const phone = async () => {
    const e164 = `+97055${String(++n).padStart(7, '0')}`;
    return { e164, id: (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id };
  };
  const link = (personId: string, phoneId: string, country = gz) =>
    h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, personId, phoneId]);
  const grant = (personId: string, phoneId: string, purposes: ConsentPurpose[], channels: Channel[], source: 'staff_recorded' | 'staff_intake' = 'staff_recorded') =>
    run((tx) => svc.record(tx, { personId, contact: { phoneNumberId: phoneId }, status: 'granted', purposes, channels, source, recordedBy: staffId }));
  const withdraw = (personId: string, phoneId: string, purposes: ConsentPurpose[], channels: Channel[]) =>
    run((tx) => svc.record(tx, { personId, contact: { phoneNumberId: phoneId }, status: 'withdrawn', purposes, channels, source: 'staff_withdrawal', recordedBy: staffId, evidence: { reason: 'asked' } }));
  const state = async (personId: string, phoneId: string, channel: Channel, purpose: ConsentPurpose) =>
    run((tx) => svc.canSend(tx, { personId, contactKey: `p:${phoneId}`, channel, purpose }));
  const events = (personId: string) => h.admin<Record<string, any>>(`select * from messaging_consents where person_id = $1 order by id`, [personId]); // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const u = await h.newUser([[gz, 'case_worker']]);
    staffId = u.id;
    worker = await h.login(u);
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    intake = await h.login(await h.newUser([[gz, 'intake_only']]));
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('STOP on whatsapp withdraws whatsapp for every person on the number and leaves sms', async () => {
    const a = await person();
    const b = await person();
    const p = await phone();
    await link(a, p.id);
    await link(b, p.id);
    await grant(a, p.id, ['application_updates'], ['whatsapp', 'sms']);
    await grant(b, p.id, ['digital_id'], ['whatsapp', 'sms']);
    const r = await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(r.personIds.sort()).toEqual([a, b].sort());
    expect(r.stopEventIds).toHaveLength(2);
    for (const who of [a, b]) {
      for (const purpose of CONSENT_PURPOSES) expect(await state(who, p.id, 'whatsapp', purpose)).toBe(false);
    }
    expect(await state(a, p.id, 'sms', 'application_updates')).toBe(true);
    expect(await state(b, p.id, 'sms', 'digital_id')).toBe(true);
  });

  it('START on a one-person number restores only tuples that this STOP withdrew', async () => {
    const a = await person();
    const p = await phone();
    await link(a, p.id);
    await grant(a, p.id, ['application_updates', 'digital_id'], ['whatsapp', 'sms']);
    const stop = await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    const r = await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(r).toEqual({ restored: 2 });
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(true);
    expect(await state(a, p.id, 'whatsapp', 'digital_id')).toBe(true);
    expect(await state(a, p.id, 'whatsapp', 'assistance_notifications')).toBe(false); // never granted
    expect(await state(a, p.id, 'sms', 'digital_id')).toBe(true);
    const start = (await events(a)).find((e) => e.source === 'start_reply')!;
    expect(start).toMatchObject({ status: 'granted', channels: ['whatsapp'], stop_event_id: stop.stopEventIds[0] });
    expect([...start.purposes].sort()).toEqual(['application_updates', 'digital_id']);
  });

  it('START does not restore a tuple staff withdrew before the STOP, or one withdrawn after it, or one never granted', async () => {
    const a = await person();
    const p = await phone();
    await link(a, p.id);
    await grant(a, p.id, ['application_updates', 'digital_id', 'distribution_reminders'], ['whatsapp']);
    await withdraw(a, p.id, ['digital_id'], ['whatsapp']); // staff, before the STOP
    await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    await withdraw(a, p.id, ['distribution_reminders'], ['whatsapp']); // staff, after the STOP
    const r = await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(r).toEqual({ restored: 1 });
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(true);
    expect(await state(a, p.id, 'whatsapp', 'digital_id')).toBe(false);
    expect(await state(a, p.id, 'whatsapp', 'distribution_reminders')).toBe(false);
    expect(await state(a, p.id, 'whatsapp', 'assistance_notifications')).toBe(false);
    // a second START finds nothing newly withdrawn by that STOP
    expect(await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }))).toEqual({ restored: 0 });
  });

  it('STOP, STOP, START restores what the first STOP withdrew; STOP, START, STOP, START works too', async () => {
    const a = await person();
    const p = await phone();
    await link(a, p.id);
    await grant(a, p.id, ['application_updates', 'digital_id'], ['whatsapp']);
    const first = await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    const second = await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(first.stopEventIds).toHaveLength(1);
    expect(second.stopEventIds).toHaveLength(0);
    expect(await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }))).toEqual({ restored: 2 });
    await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(await state(a, p.id, 'whatsapp', 'digital_id')).toBe(false);
    expect(await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }))).toEqual({ restored: 2 });
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(true);
  });

  it('START on a number shared by two people restores nothing and opens a start_shared_number exception', async () => {
    const a = await person();
    const b = await person();
    const p = await phone();
    await link(a, p.id);
    await link(b, p.id);
    await grant(a, p.id, ['application_updates'], ['whatsapp']);
    await grant(b, p.id, ['application_updates'], ['whatsapp']);
    await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    const r = await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(r).toHaveProperty('exceptionId');
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(false);
    expect(await state(b, p.id, 'whatsapp', 'application_updates')).toBe(false);
    const ex = await h.admin<Record<string, any>>(`select * from consent_exceptions where id = $1`, [(r as { exceptionId: string }).exceptionId]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ex[0]).toMatchObject({ kind: 'start_shared_number', status: 'open', phone_number_id: p.id, country_id: gz });
    expect(ex[0]!.detail).toMatchObject({ channel: 'whatsapp' });
  });

  it('one number shared by persons in two countries: STOP withdraws both with each one\'s own country; START opens one follow-up per country', async () => {
    const a = await person(gz);
    const b = await person(eg); // outside the session's countries (gz only): the webhook has no session at all
    const p = await phone();
    await link(a, p.id, gz);
    await link(b, p.id, eg);
    await grant(a, p.id, ['application_updates'], ['whatsapp']);
    await h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates}','{whatsapp}','staff_recorded')`, [eg, b, p.id]);
    const r = await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(r.personIds.sort()).toEqual([a, b].sort());
    expect(r.stopEventIds).toHaveLength(2);
    const stops = await h.admin<{ person_id: string; country_id: string }>(`select person_id, country_id from messaging_consents where source = 'stop_reply' and phone_number_id = $1`, [p.id]);
    expect(stops.find((e) => e.person_id === a)?.country_id).toBe(gz);
    expect(stops.find((e) => e.person_id === b)?.country_id).toBe(eg);
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(false);
    expect((await h.admin<{ status: string }>(`select status from current_messaging_consent where person_id = $1 and channel = 'whatsapp'`, [b]))[0]!.status).toBe('withdrawn');
    expect((await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'whatsapp' }))).stopEventIds).toHaveLength(0); // repeated: no-op
    const start = await run((tx) => svc.applyStart(tx, { e164: p.e164, channel: 'whatsapp' }));
    expect(start).toHaveProperty('exceptionId');
    const ex = await h.admin<{ country_id: string; detail: { personIds: string[] } }>(`select country_id, detail from consent_exceptions where phone_number_id = $1 order by country_id`, [p.id]);
    expect(ex.map((e) => e.country_id).sort()).toEqual([gz, eg].sort());
    expect(ex.find((e) => e.country_id === eg)!.detail.personIds).toEqual([b]);
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(false);
  });

  it('unticked optional box writes no event (not a withdrawal)', async () => {
    const e164 = '0599 700 001';
    const id = (await inGz(h.post('/api/intake/drafts', intake, {})).expect(201)).body.id as string;
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: form(e164, { whatsapp: false, sms: false, email: false }) })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${id}/submit`, intake, {})).set('Idempotency-Key', randomUUID()).expect(201);
    const rows = await h.admin(`select m.id from messaging_consents m join persons p on p.id = m.person_id where p.household_id = $1`, [res.body.householdIds[0]]);
    expect(rows).toHaveLength(0);
  });

  it('withdrawal requires a reason (reason_required)', async () => {
    const a = await person();
    const p = await phone();
    await link(a, p.id);
    const body = { contact: { phoneNumberId: p.id }, status: 'withdrawn', purposes: ['application_updates'], channels: ['whatsapp'] };
    const refused = await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, body)).expect(422);
    expect(refused.body).toMatchObject({ error: 'reason_required' });
    await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, { ...body, reason: '   ' })).expect(422);
    expect(await events(a)).toHaveLength(0);
    await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, { ...body, reason: 'Asked by phone' })).expect(201);
    expect((await events(a))[0]).toMatchObject({ status: 'withdrawn', source: 'staff_withdrawal', evidence: { reason: 'Asked by phone' }, recorded_by: staffId });
  });

  it('records a grant, lists it, and refuses other countries, viewers, foreign contacts and mismatched channels', async () => {
    const a = await person();
    const p = await phone();
    const stranger = await phone();
    await link(a, p.id);
    const body = { contact: { phoneNumberId: p.id }, status: 'granted', purposes: ['application_updates'], channels: ['whatsapp'], wordingVersion: 'v1', consentedOn: '2026-12-01' };
    await inGz(h.post(`/api/persons/${a}/messaging-consent`, viewer, body)).expect(403);
    await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, { ...body, contact: { phoneNumberId: stranger.id } })).expect(422);
    expect((await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, { ...body, channels: ['email'] })).expect(422)).body).toMatchObject({ error: 'consent_channel_mismatch' });
    await inGz(h.post(`/api/persons/${a}/messaging-consent`, worker, body)).expect(201);
    const list = await inGz(h.get(`/api/persons/${a}/messaging-consent`, viewer)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ contactKey: `p:${p.id}`, channel: 'whatsapp', purpose: 'application_updates', status: 'granted', source: 'staff_recorded' });
    expect((await events(a))[0]).toMatchObject({ source: 'staff_recorded', wording_version: 'v1', consented_on: new Date('2026-12-01T00:00:00') });
    const other = await person(eg);
    await inGz(h.get(`/api/persons/${other}/messaging-consent`, viewer)).expect(404);
  });

  it('staff stop email on an address the person gave on the application or agreed on; never on another person\'s address', async () => {
    const given = await person();
    await h.admin(`update persons set details = '{"email": " Given@Example.org "}'::jsonb where id = $1`, [given]);
    const agreed = await person();
    await run((tx) => svc.record(tx, { personId: agreed, contact: { email: 'agreed@example.org' }, status: 'granted', purposes: ['application_updates', 'digital_id'], channels: ['email'], source: 'public_form', recordedBy: staffId }));
    const stop = (id: string, email: string, as = worker) => inGz(h.post(`/api/persons/${id}/messaging-consent`, as, { contact: { email }, status: 'withdrawn', purposes: ['application_updates', 'digital_id'], channels: ['email'], reason: 'Asked by phone' }));
    expect((await stop(given, 'agreed@example.org').expect(422)).body).toMatchObject({ error: 'consent_contact_not_on_person' });
    await stop(given, 'given@example.org', viewer).expect(403);
    await stop(given, 'given@example.org').expect(201);
    await stop(agreed, 'Agreed@example.org').expect(201);
    expect(await run((tx) => emailWithdrawn(tx, given, 'given@example.org'))).toBe(true);
    expect(await run((tx) => svc.canSend(tx, { personId: agreed, contactKey: 'e:agreed@example.org', channel: 'email', purpose: 'digital_id' }))).toBe(false);
    expect((await events(agreed)).at(-1)).toMatchObject({ source: 'staff_withdrawal', evidence: { reason: 'Asked by phone' }, recorded_by: staffId });
  });

  it('copyInvitationConsent keeps recorded_at, staff, wording and scope and never adds purposes', async () => {
    const a = await person();
    const p = await phone();
    await link(a, p.id);
    const [inv] = await h.admin<{ id: string }>(
      `insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'Guest',$2,'ar',$3,now() + interval '7 days') returning id`,
      [gz, p.id, Buffer.alloc(32, ++n)]);
    const when = '2026-11-03T10:00:00Z';
    await h.admin(
      `insert into invitation_consents (invitation_id, purposes, channels, source, wording_version, recorded_by, recorded_at) values ($1, array['invitation'], array['whatsapp','email'], 'invitation_only', 'inv-v3', $2, $3)`,
      [inv!.id, staffId, when]);
    expect(await run((tx) => svc.copyInvitationConsent(tx, inv!.id, a))).toBe(1);
    const [e] = await events(a);
    expect(e).toMatchObject({ status: 'granted', source: 'invitation_only', wording_version: 'inv-v3', recorded_by: staffId, invitation_id: inv!.id, phone_number_id: p.id });
    expect(e!.purposes).toEqual(['invitation']);
    expect(e!.channels).toEqual(['whatsapp']); // email does not fit a phone contact point
    expect(new Date(e!.recorded_at).toISOString()).toBe('2026-11-03T10:00:00.000Z');
    expect(await state(a, p.id, 'whatsapp', 'invitation')).toBe(true);
    expect(await state(a, p.id, 'whatsapp', 'application_updates')).toBe(false);
    expect(await run((tx) => svc.copyInvitationConsent(tx, inv!.id, a))).toBe(0); // copied once
    const stranger = await person();
    expect(await run((tx) => svc.copyInvitationConsent(tx, inv!.id, stranger))).toBe(0); // no matching contact point
    expect(await events(stranger)).toHaveLength(0);
  });

  it('staff intake with messaging.whatsapp true writes a staff_intake event for that person\'s own phone', async () => {
    const e164 = '0599 700 002';
    const id = (await inGz(h.post('/api/intake/drafts', intake, {})).expect(201)).body.id as string;
    await inGz(h.put(`/api/intake/drafts/${id}`, intake, { payload: form(e164, { whatsapp: true, wordingVersion: 'intake-v1' }) })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${id}/submit`, intake, {})).set('Idempotency-Key', randomUUID()).expect(201);
    const rows = await h.admin<Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `select m.*, n.e164 from messaging_consents m join persons p on p.id = m.person_id join phone_numbers n on n.id = m.phone_number_id where p.household_id = $1`, [res.body.householdIds[0]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'granted', source: 'staff_intake', channels: ['whatsapp'], wording_version: 'intake-v1' });
    expect(rows[0]!.purposes).not.toContain('invitation');
    expect(rows[0]!.e164).toMatch(/^\+/);
    // a box ticked without a wording version is refused
    const id2 = (await inGz(h.post('/api/intake/drafts', intake, {})).expect(201)).body.id as string;
    await inGz(h.put(`/api/intake/drafts/${id2}`, intake, { payload: form('0599 700 003', { whatsapp: true }) })).expect(200);
    await inGz(h.post(`/api/intake/drafts/${id2}/submit`, intake, {})).set('Idempotency-Key', randomUUID()).expect(422);
  });

  it('a new phone number added to a person has no consent', async () => {
    const a = await person();
    const first = await phone();
    const second = await phone();
    await link(a, first.id);
    await grant(a, first.id, ['application_updates'], ['whatsapp', 'sms']);
    await link(a, second.id);
    for (const ch of ['whatsapp', 'sms'] as const) expect(await state(a, second.id, ch, 'application_updates')).toBe(false);
    const cur = await run((tx) => svc.current(tx, a));
    expect(cur.every((c) => c.contactKey === `p:${first.id}`)).toBe(true);
    expect(await state(a, first.id, 'whatsapp', 'application_updates')).toBe(true);
  });

  it('canSend and current agree with the pure resolveConsent on the same events', async () => {
    const a = await person();
    const p = await phone();
    const email = `agree-${randomUUID().slice(0, 6)}@example.org`;
    await link(a, p.id);
    await h.admin(`insert into person_contacts (country_id, person_id, email, contact_role) values ($1,$2,$3,'own')`, [gz, a, email]);
    await grant(a, p.id, ['application_updates', 'digital_id'], ['whatsapp', 'sms']);
    await withdraw(a, p.id, ['digital_id'], ['sms']);
    await grant(a, p.id, ['digital_id', 'distribution_reminders'], ['whatsapp']);
    await run((tx) => svc.record(tx, { personId: a, contact: { email: email.toUpperCase() }, status: 'granted', purposes: ['application_updates'], channels: ['email'], source: 'staff_recorded' }));
    await run((tx) => svc.applyStop(tx, { e164: p.e164, channel: 'sms' }));
    await grant(a, p.id, ['application_updates'], ['sms']);
    const raw = await events(a);
    const evs: ConsentEvent[] = raw.map((r) => ({
      id: r.id, personId: r.person_id, contactKey: r.phone_number_id ? `p:${r.phone_number_id}` : `e:${String(r.email).toLowerCase()}`,
      status: r.status, purposes: r.purposes, channels: r.channels, recordedAt: new Date(r.recorded_at),
    }));
    const keys = [`p:${p.id}`, `e:${email.toLowerCase()}`];
    let checked = 0;
    for (const contactKey of keys) for (const channel of CHANNELS) for (const purpose of CONSENT_PURPOSES) {
      const expected = resolveConsent(evs, { personId: a, contactKey, channel, purpose }) === 'granted';
      expect(await run((tx) => svc.canSend(tx, { personId: a, contactKey, channel, purpose })), `${contactKey} ${channel} ${purpose}`).toBe(expected);
      checked += 1;
    }
    expect(checked).toBe(30);
    const cur = await run((tx) => svc.current(tx, a));
    for (const c of cur) expect(resolveConsent(evs, { personId: a, contactKey: c.contactKey, channel: c.channel, purpose: c.purpose })).toBe(c.status);
    expect(cur.length).toBeGreaterThan(0);
  });
});

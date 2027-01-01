import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { ConsentService } from '../messaging/consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MEETING = { date: '2026-12-11', method: 'in_person' };
const WA = { sid: 'XEwa', kind: 'whatsapp', address: '+970590000001' };
const SMS = { sid: 'PNsms', kind: 'sms_number', address: '+970590000002' };

describe('approval gives the digital ID', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let staffId: string;
  let mgr: Session;
  let egMgr: Session;
  let worker: Session;
  let programId: string;
  let n = 0;
  const consent = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz, eg], requestId: 'r' });
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const setSettings = (settings: Record<string, unknown>, country = gz) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [country, JSON.stringify(settings)]);
  const decide = (s: Session, itemId: string, body: object) => idem(inGz(h.post(`/api/review/${itemId}/decision`, s, body)));
  const approve = (itemId: string) => decide(mgr, itemId, { decision: 'approve', programIds: [programId], meeting: MEETING });
  const outbox = (householdId: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1 order by created_at, id`, [householdId]);
  const digital = (householdId: string) => h.admin<Row>(`select * from digital_ids where household_id = $1 and kind = 'digital' order by issued_at, id`, [householdId]);

  /** A pending household: a head (and a spouse), each with their own phone; consent per person when asked. */
  async function pending(o: { spouse?: boolean; consent?: boolean; headDeceased?: boolean; spouseConsent?: boolean; lang?: 'ar' | 'en' } = {}) {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'pending_review','two_parents','staff',$2) returning id`, [gz, o.lang ?? 'ar']);
    const householdId = x!.id;
    const person = async (role: string, name: string, withConsent: boolean, deceased = false) => {
      const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, deceased) values ($1,$2,$3,$4,'1980-01-01','male',$5) returning id`, [gz, householdId, role, name, deceased]);
      const e164 = `+97059${String(++n).padStart(7, '0')}`;
      const [ph] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]);
      await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, ph!.id]);
      if (withConsent) {
        await withTx(ctx(), (tx) => consent.record(tx, { personId: p!.id, contact: { phoneNumberId: ph!.id }, status: 'granted', purposes: ['application_updates', 'digital_id'], channels: ['whatsapp'], source: 'staff_recorded', recordedBy: staffId }));
      }
      return p!.id;
    };
    const head = await person('head', `Head ${n}`, o.consent !== false, o.headDeceased === true);
    const spouse = o.spouse ? await person('spouse', `Spouse ${n}`, o.spouseConsent ?? o.consent !== false) : null;
    const [item] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, householdId]);
    return { householdId, head, spouse, itemId: item!.id };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    staffId = (await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']])).id;
    mgr = await h.login(await h.newUser([[gz, 'country_manager']]));
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2), ($1,$3)`, [programId, gz, eg]);
    await h.admin(`insert into twilio_senders (sid, kind, address) values ($1,$2,$3), ($4,$5,$6)`, [WA.sid, WA.kind, WA.address, SMS.sid, SMS.kind, SMS.address]);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','approval','ar','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,$2,$3)`, [gz, WA.sid, SMS.sid]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'approval_digital_id','ar','HXok'), ($1,'approval_digital_id','en','HXok'), ($1,'application_received','ar','HXok')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    // no quiet hours (start = end), nothing paused, the defaults for the rest
    await setSettings({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00', spouseCards: false, digitalIdOnApproval: true, familyEmailAllowed: false });
    await h.admin(`delete from messaging_type_settings`);
  });

  it('approve with digitalIdOnApproval -> one digital token per holder and one queued approval_digital_id message per holder with consent', async () => {
    await setSettings({ spouseCards: true });
    const f = await pending({ spouse: true });
    const res = await approve(f.itemId).expect(201);
    expect(res.body.household.status).toBe('active');
    expect(res.body.digitalId).toMatchObject({ off: false, needsHolder: false });
    expect(res.body.digitalId.issued.map((i: Row) => i.personId).sort()).toEqual([f.head, f.spouse].sort());

    const ids = await digital(f.householdId);
    expect(ids).toHaveLength(2);
    expect(ids.map((d) => [d.holder_person_id, d.holder_role]).sort()).toEqual([[f.head, 'head'], [f.spouse, 'spouse']].sort());
    expect(ids.every((d) => d.revoked_at === null && d.token_ciphertext !== null)).toBe(true);

    const rows = (await outbox(f.householdId)).filter((r) => r.purpose === 'approval_digital_id');
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toMatchObject({ status: 'queued', channel: 'whatsapp', recipient_kind: 'household' });
      const d = ids.find((x) => x.holder_person_id === r.person_id)!;
      expect(r.vars).toEqual({ linkRef: `digital:${d.id}` }); // a reference only: never the token or a link
      expect(JSON.stringify(r)).not.toContain('tp1.');
    }
    // each holder's message goes to that holder's own number
    expect(new Set(rows.map((r) => r.phone_number_id)).size).toBe(2);
    expect(Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'send-household-message' and data->>'outboxId' = any($1)`, [rows.map((r) => r.id)]))[0]!.c)).toBe(2);
  });

  it('without spouse cards only the head gets a digital ID', async () => {
    const f = await pending({ spouse: true });
    await approve(f.itemId).expect(201);
    expect((await digital(f.householdId)).map((d) => d.holder_person_id)).toEqual([f.head]);
  });

  it('approve without consent -> token issued, message suppressed no_consent, profile shows it', async () => {
    const f = await pending({ consent: false });
    const res = await approve(f.itemId).expect(201);
    expect(res.body.digitalId.issued[0].message).toMatchObject({ status: 'suppressed', reason: 'no_consent' });
    expect(await digital(f.householdId)).toHaveLength(1);
    const rows = await outbox(f.householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent', purpose: 'approval_digital_id' });
    const reach = (await inGz(h.get(`/api/households/${f.householdId}/reach`, worker)).expect(200)).body;
    expect(reach.digitalIds[0]).toMatchObject({ holderPersonId: f.head, revokedAt: null, lastMessage: { status: 'suppressed', suppressReason: 'no_consent' } });
    expect(reach.thread.items[0]).toMatchObject({ purpose: 'approval_digital_id', status: 'suppressed', suppressReason: 'no_consent' });
    expect(JSON.stringify(reach)).not.toMatch(/tp1\./);
  });

  it('the country switch "digital ID on approval" off -> approved, nothing issued or sent', async () => {
    await setSettings({ digitalIdOnApproval: false });
    const f = await pending();
    const res = await approve(f.itemId).expect(201);
    expect(res.body.digitalId).toMatchObject({ off: true, issued: [] });
    expect(await digital(f.householdId)).toHaveLength(0);
    expect(await outbox(f.householdId)).toHaveLength(0);
  });

  it('a deceased head: the approval goes through, nothing is issued, and staff choose a holder (reissue without one says what is needed)', async () => {
    await setSettings({ spouseCards: true });
    const f = await pending({ spouse: true, headDeceased: true });
    const res = await approve(f.itemId).expect(201);
    expect(res.body.household.status).toBe('active');
    expect(res.body.digitalId).toMatchObject({ needsHolder: true, issued: [] });
    expect(await digital(f.householdId)).toHaveLength(0);

    const refused = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/reissue`, worker, {}))).expect(422);
    expect(refused.body).toMatchObject({ error: 'holder_needed' });
    expect(refused.body.message).toContain('Choose the living spouse');
    const deceased = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/reissue`, worker, { holderPersonId: f.head }))).expect(422);
    expect(deceased.body).toMatchObject({ error: 'holder_invalid' });

    const ok = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/reissue`, worker, { holderPersonId: f.spouse }))).expect(201);
    expect(ok.body.sent).toMatchObject({ personId: f.spouse });
    expect((await digital(f.householdId)).map((d) => d.holder_person_id)).toEqual([f.spouse]);
  });

  it('resend uses revealDigital and the same link; reissue revokes and sends a new link', async () => {
    const f = await pending();
    await approve(f.itemId).expect(201);
    const [first] = await digital(f.householdId);
    await h.admin(`update outbox_messages set status = 'delivered', sent_at = now() where household_id = $1`, [f.householdId]);

    const res = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/resend`, worker, {}))).expect(200);
    expect(res.body.sent).toHaveLength(1);
    expect(res.body.sent[0]).toMatchObject({ digitalIdId: first!.id, message: { status: 'queued' } });
    // same token, no new digital ID, the reveal is audited without the plaintext
    expect(await digital(f.householdId)).toHaveLength(1);
    const audit = await h.admin<Row>(`select audit_log::text as text from audit_log where action = 'digital_id_reveal' and context->>'digitalIdId' = $1`, [first!.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.text).not.toContain('tp1.');
    const rows = (await outbox(f.householdId)).filter((r) => r.status === 'queued');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.vars).toEqual({ linkRef: `digital:${first!.id}` });
    expect(rows[0]!.idempotency_key).toMatch(/^manual:digital:/); // staff's resend is not a duplicate of the first message

    const re = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/reissue`, worker, { holderPersonId: f.head }))).expect(201);
    const all = await digital(f.householdId);
    expect(all).toHaveLength(2);
    const [old, fresh] = all;
    expect(old).toMatchObject({ id: first!.id, revoke_reason: 'reissued' });
    expect(old!.revoked_at).not.toBeNull();
    expect(fresh!.revoked_at).toBeNull();
    expect(re.body.sent).toMatchObject({ digitalIdId: fresh!.id, message: { status: 'queued' } });
    expect((await outbox(f.householdId)).find((r) => r.id === re.body.sent.message.outboxId)!.vars).toEqual({ linkRef: `digital:${fresh!.id}` });

    // the revoked one cannot be sent again, and with nothing live a resend says so
    await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/revoke`, worker, { reason: 'lost phone' }))).expect(200);
    const none = await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/resend`, worker, {}))).expect(404);
    expect(none.body).toMatchObject({ error: 'no_digital_id' });
  });

  it('resend, revoke and reissue are for the household\'s own country and need records_edit', async () => {
    const f = await pending();
    await approve(f.itemId).expect(201);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await idem(inGz(h.post(`/api/households/${f.householdId}/digital-id/resend`, viewer, {}))).expect(403);
    // a manager of Egypt, working in Egypt, asks for a Gaza household: not found
    for (const path of ['resend', 'reissue']) {
      const r = await idem(h.post(`/api/households/${f.householdId}/digital-id/${path}`, egMgr, {}).set('x-country-id', eg)).expect(404);
      expect(r.body).toMatchObject({ error: 'household_not_found' });
    }
    expect((await digital(f.householdId)).filter((d) => d.revoked_at === null)).toHaveLength(1);
    await h.get(`/api/households/${f.householdId}/reach`, egMgr).set('x-country-id', eg).expect(404);
  });

  it('rejection or waiting list sends nothing while their message types are off (the 4c default)', async () => {
    const a = await pending();
    await decide(mgr, a.itemId, { decision: 'deny', reason: 'criteria' }).expect(201);
    const b = await pending();
    const res = await decide(mgr, b.itemId, { decision: 'waiting_list', programIds: [programId], meeting: MEETING }).expect(201);
    expect(res.body.digitalId).toBeNull();
    for (const x of [a, b]) {
      expect(await digital(x.householdId)).toHaveLength(0);
      expect(await outbox(x.householdId)).toHaveLength(0);
    }
  });

  it('undoing an approval revokes the digital IDs it issued', async () => {
    const f = await pending();
    await approve(f.itemId).expect(201);
    expect((await digital(f.householdId))[0]!.revoked_at).toBeNull();
    await inGz(h.post(`/api/review/${f.itemId}/undo`, mgr, {})).expect(201);
    expect((await digital(f.householdId))[0]).toMatchObject({ revoke_reason: 'approval_undone' });
  });

  it('profile blocks read consent per contact, channel and purpose, and the message history', async () => {
    const f = await pending({ spouse: true, spouseConsent: false });
    await approve(f.itemId).expect(201);
    const reach = (await inGz(h.get(`/api/households/${f.householdId}/reach`, worker)).expect(200)).body;
    expect(reach.persons.map((p: Row) => p.id)).toEqual([f.head, f.spouse]);
    const head = reach.persons[0];
    expect(head.contacts).toHaveLength(1);
    expect(head.contacts[0]).toMatchObject({ kind: 'phone' });
    expect(head.contacts[0].masked).toMatch(/•••/);
    const mine = reach.consent.filter((c: Row) => c.personId === f.head);
    expect(mine.map((c: Row) => `${c.channel}:${c.purpose}:${c.status}`).sort()).toEqual(['whatsapp:application_updates:granted', 'whatsapp:digital_id:granted']);
    expect(mine[0]).toMatchObject({ source: 'staff_recorded' });
    expect(reach.consent.filter((c: Row) => c.personId === f.spouse)).toEqual([]);
    expect(reach.thread.items).toHaveLength(1);
    expect(reach.thread.items[0]).toMatchObject({ personId: f.head, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'queued' });
  });

  it('the profile lists the address given on the application before anything was agreed on it, once, so staff can stop it', async () => {
    const f = await pending({ consent: false });
    await h.admin(`update persons set details = coalesce(details, '{}'::jsonb) || '{"email": "Given@example.org"}'::jsonb where id = $1`, [f.head]);
    const emails = async () => (await inGz(h.get(`/api/households/${f.householdId}/reach`, worker)).expect(200)).body.persons[0].contacts.filter((c: Row) => c.kind === 'email');
    expect(await emails()).toEqual([{ kind: 'email', key: 'e:given@example.org', masked: 'g•••@example.org' }]);
    await inGz(h.post(`/api/persons/${f.head}/messaging-consent`, worker, { contact: { email: 'given@example.org' }, status: 'withdrawn', purposes: ['digital_id'], channels: ['email'], reason: 'Asked' })).expect(201);
    expect(await emails()).toHaveLength(1);
  });

  it('family email obeys the pauses and quiet hours: held while paused (no job), not_before inside quiet hours', async () => {
    await setSettings({ familyEmailAllowed: true });
    const mk = async () => {
      const f = await pending({ consent: false });
      await withTx(ctx(), (tx) => consent.record(tx, { personId: f.head, contact: { email: 'amal@example.org' }, status: 'granted', purposes: ['application_updates', 'digital_id'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
      await approve(f.itemId).expect(201);
      return (await outbox(f.householdId)).find((r) => r.channel === 'email')!;
    };
    const jobs = async (id: string) => Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'email.send' and data->>'outboxId' = $1`, [id]))[0]!.c);
    await setSettings({ messagingPaused: true });
    const held = await mk();
    expect(held).toMatchObject({ status: 'queued', hold_reason: 'paused' });
    expect(await jobs(held.id)).toBe(0);
    await setSettings({ messagingPaused: false });
    await h.admin(`update messaging_config set global_paused = true where id = 1`);
    const g = await mk();
    expect(g).toMatchObject({ status: 'queued', hold_reason: 'paused' });
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    await setSettings({ quietStart: '00:00', quietEnd: '23:59' });
    const quiet = await mk();
    expect(quiet.not_before).not.toBeNull();
    expect(await jobs(quiet.id)).toBe(0);
    await setSettings({ quietStart: '00:00', quietEnd: '00:00' });
  });

  it('an address given on the application gets the approval email though no message consent was given; not where the country does not allow it, nor after email was withdrawn', async () => {
    const withEmail = async (o: { allowed: boolean; withdrawn?: boolean }) => {
      await setSettings({ familyEmailAllowed: o.allowed });
      const f = await pending({ consent: false });
      await h.admin(`update persons set details = coalesce(details, '{}'::jsonb) || '{"email": "given@example.org"}'::jsonb where id = $1`, [f.head]);
      if (o.withdrawn) await withTx(ctx(), (tx) => consent.record(tx, { personId: f.head, contact: { email: 'given@example.org' }, status: 'withdrawn', purposes: ['application_updates', 'digital_id'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
      await approve(f.itemId).expect(201);
      return (await outbox(f.householdId)).filter((r) => r.channel === 'email');
    };
    expect(await withEmail({ allowed: false })).toEqual([]);
    expect(await withEmail({ allowed: true })).toMatchObject([{ status: 'queued', email: 'given@example.org', purpose: 'approval_digital_id' }]);
    expect(await withEmail({ allowed: true, withdrawn: true })).toEqual([]);
  });

  it('family email: only where the country allows it, to an address with email consent, with a link reference and no phone consent needed', async () => {
    const withEmail = async () => {
      const f = await pending({ consent: false });
      await withTx(ctx(), (tx) => consent.record(tx, { personId: f.head, contact: { email: 'amal@example.org' }, status: 'granted', purposes: ['application_updates', 'digital_id'], channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
      return f;
    };
    const off = await withEmail();
    await approve(off.itemId).expect(201);
    expect((await outbox(off.householdId)).filter((r) => r.channel === 'email')).toHaveLength(0);

    await setSettings({ familyEmailAllowed: true });
    const on = await withEmail();
    const res = await approve(on.itemId).expect(201);
    expect(res.body.digitalId.issued[0].email).toMatchObject({ status: 'queued' });
    const rows = await outbox(on.householdId);
    const mail = rows.find((r) => r.channel === 'email')!;
    const d = (await digital(on.householdId))[0]!;
    expect(mail).toMatchObject({ status: 'queued', contact_kind: 'email', email: 'amal@example.org', purpose: 'approval_digital_id', phone_number_id: null });
    expect(mail.vars).toEqual({ linkRef: `digital:${d.id}` });
    expect(rows.find((r) => r.channel === 'whatsapp')).toMatchObject({ status: 'suppressed', suppress_reason: 'no_consent' });
    expect(Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'email.send' and data->>'outboxId' = $1`, [mail.id]))[0]!.c)).toBe(1);
    // the profile lists the email as a contact point, masked
    const reach = (await inGz(h.get(`/api/households/${on.householdId}/reach`, worker)).expect(200)).body;
    expect(reach.persons[0].contacts.find((c: Row) => c.kind === 'email').masked).toBe('a•••@example.org');
    expect(reach.familyEmailAllowed).toBe(true);
  });
});

describe('application received', () => {
  let h: H;
  let gz: string;
  let staff: Session;
  let seq = 0;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);

  const form = (messaging?: Record<string, unknown>) => {
    seq += 1;
    const m = (key: string, o: Record<string, unknown>) => named({ key, nameEn: `${key} recv ${seq}`, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
    const members = [
      m('husband', { roleInHousehold: 'head', maritalStatus: 'married', phone: `+970591${String(1000000 + seq)}` }),
      m('wife', { roleInHousehold: 'spouse', gender: 'female', maritalStatus: 'married', dob: '1984-02-02' }),
      m('kid', { roleInHousehold: 'child', dob: '2015-03-03' }),
    ];
    return completeIntake({
      familyType: 'two_parents',
      units: [{ key: 'u1', headKey: 'husband', members }],
      address: { governorate: 'Gaza', area: 'Rimal' },
      housing: 'renting',
      children: [{ personKey: 'kid', schooling: 'in_school' }],
      consent: { privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: members.map((x) => ({ personKey: x.key, agreed: true, ...(x.key === 'husband' && messaging ? { messaging } : {}) })) },
    }, { country: 'GZ' });
  };
  async function submit(payload: object) {
    const d = await inGz(h.post('/api/intake/drafts', staff, {})).expect(201);
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, staff, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, staff, {})).set('Idempotency-Key', randomUUID()); if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return res.body.householdIds as string[];
  }
  const received = (householdId: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1 and purpose = 'application_received'`, [householdId]);

  it('a person whose own consent is unticked records no messaging consent: the submit is refused and nothing is written', async () => {
    const payload = form({ whatsapp: true, wordingVersion: '2026-12-v1' }) as { consent: { perPerson: Array<{ personKey: string; agreed: boolean }> }; units: Array<{ members: Array<{ phone?: string }> }> };
    payload.consent.perPerson.find((p) => p.personKey === 'husband')!.agreed = false;
    const phone = payload.units[0]!.members[0]!.phone!;
    const d = await inGz(h.post('/api/intake/drafts', staff, {})).expect(201);
    await inGz(h.put(`/api/intake/drafts/${d.body.id}`, staff, { payload })).expect(200);
    const res = await inGz(h.post(`/api/intake/drafts/${d.body.id}/submit`, staff, {})).set('Idempotency-Key', randomUUID());
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: 'consent_missing' });
    expect(await h.admin(`select 1 from messaging_consents c join phone_numbers p on p.id = c.phone_number_id where p.e164 = $1`, [phone])).toHaveLength(0);
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    staff = await h.login(await h.newUser([[gz, 'case_worker']]));
    await h.admin(`insert into twilio_senders (sid, kind, address) values ($1,$2,$3)`, [WA.sid, WA.kind, WA.address]);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','recv','ar','{}','approved'), ('HXen','recv','en','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid) values ($1,$2)`, [gz, WA.sid]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'application_received','ar','HXok'), ($1,'application_received','en','HXen')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    await h.admin(`update countries set settings = settings || '{"messagingPaused":false,"quietStart":"00:00","quietEnd":"00:00"}'::jsonb where id = $1`, [gz]);
  });
  afterAll(() => h?.stop());

  it('staff intake with the WhatsApp box ticked queues one "application received" for the head; without consent, none', async () => {
    const [ticked] = await submit(form({ whatsapp: true, wordingVersion: '2026-12-v1' }));
    const rows = await received(ticked!);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'queued', channel: 'whatsapp', idempotency_key: `application_received:${ticked}` });
    const [plain] = await submit(form());
    expect(await received(plain!)).toHaveLength(0);
  });
});

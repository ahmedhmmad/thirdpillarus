import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { twilioSignature } from '@bms/messaging';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import type { RequestCtx } from '../../platform/tx';
import { ConfigService } from './config.service';
import { classifyInbound, HooksService, PREVIOUS_TOKEN_GRACE_MS } from './hooks.service';

type H = Awaited<ReturnType<typeof startHarness>>;
const BASE = 'http://localhost:5173'; // the harness's APP_BASE_URL default: the public URL the signature covers
const SIDS = { accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32) };

describe('Twilio webhooks and manual message actions', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let hooks: HooksService;
  let token = '';
  let version = 0;
  let adminCtx: RequestCtx;
  let worker: Session;
  let viewer: Session;
  let n = 0;
  const warn = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  afterEach(() => { hooks.now = () => new Date(); vi.restoreAllMocks(); });

  /** Activates a new Auth Token through the real settings service, so the history the webhook reads is the real one. */
  const rotate = async (tag: string): Promise<string> => {
    const view = await h.app.get(ConfigService).saveCredentials(adminCtx, {
      ...SIDS, apiKeySecret: 'api-secret-0000', authToken: `auth-token-${tag}-1111`, turnstileSiteKey: 'site', turnstileSecret: 'turnstile-2222', expectedConfigVersion: version,
    });
    version = view.configVersion;
    return `auth-token-${tag}-1111`;
  };

  const post = (path: string, params: Record<string, string>, signWith: string | null = token, signature?: string) => {
    const r = h.withOrigin(h.http().post(path)).type('form');
    const sig = signature ?? (signWith ? twilioSignature(signWith, `${BASE}${path}`, params) : undefined);
    if (sig) r.set('x-twilio-signature', sig);
    return r.send(params);
  };
  const outboxId = (): string => randomUUID();

  const household = async (country = gz) => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]))[0]!.id;
    const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [country, hh, `P-${randomUUID().slice(0, 6)}`]))[0]!.id;
    return { hh, person };
  };
  const phone = async () => {
    const e164 = `+97058${String(++n).padStart(7, '0')}`;
    return { e164, id: (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id };
  };
  const link = (person: string, phoneId: string, country = gz) =>
    h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phoneId]);
  const grant = (person: string, phoneId: string, country = gz, purposes = '{application_updates,digital_id}', channels = '{whatsapp,sms}') =>
    h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'granted',$4,$5,'staff_recorded')`, [country, person, phoneId, purposes, channels]);
  const canSend = async (person: string, phoneId: string, channel: string, purpose = 'application_updates') =>
    (await h.admin<{ status: string }>(`select status from current_messaging_consent where person_id = $1 and contact_key = $2 and channel = $3 and purpose = $4`, [person, `p:${phoneId}`, channel, purpose]))[0]?.status === 'granted';
  const outbox = async (f: { hh: string; person: string; phoneId: string }, o: { status?: string; channel?: string; sid?: string | null; country?: string } = {}) =>
    (await h.admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, provider_id, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, sent_at)
       values ($1,$2,'household','application_received','{}'::jsonb,$3,$4,'application_received',$5,'ar','phone',$6,$7,$8, now()) returning id`,
      [`k:${randomUUID()}`, o.channel ?? 'whatsapp', o.status ?? 'accepted', o.sid === undefined ? `SM${randomUUID().replace(/-/g, '')}` : o.sid, o.country ?? gz, f.phoneId, f.hh, f.person]))[0]!.id;
  const row = async (id: string) => (await h.admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const callbacks = async (sid: string) => (await h.admin<{ status: string }>(`select status from outbox_callbacks where sid = $1 order by status`, [sid])).map((r) => r.status);
  const status = (o: string | null, sid: string, s: string, extra: Record<string, string> = {}, signWith: string | null = token) =>
    post(`/hooks/twilio/status${o ? `?o=${o}` : ''}`, { MessageSid: sid, MessageStatus: s, ...extra }, signWith);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    hooks = h.app.get(HooksService);
    const admin = await h.newUser([[gz, 'system_admin'], [eg, 'system_admin']]);
    adminCtx = { userId: admin.id, countryIds: [gz, eg], requestId: 'r' };
    h.twilio.accept();
    token = await rotate('one');
    worker = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await h.admin(`insert into twilio_senders (sid, kind, address) values ('XEwa','whatsapp','+970590000001'), ('PNsms','sms_number','+970590000002')`);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXok','recv','ar','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa','PNsms')`, [gz]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'application_received','ar','HXok')`, [gz]);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded or public on purpose', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
    const pub = listRoutes(h.app).filter((r) => r.controller === 'HooksController');
    expect(pub.map((r) => r.handler).sort()).toEqual(['inbound', 'status']);
    expect(pub.every((r) => r.isPublic)).toBe(true);
  });

  it('the origin guard still applies: no origin secret -> 403 before the signature is looked at', async () => {
    const params = { MessageSid: 'SM1', MessageStatus: 'delivered' };
    await h.http().post('/hooks/twilio/status').type('form').set('x-twilio-signature', twilioSignature(token, `${BASE}/hooks/twilio/status`, params)).send(params).expect(403);
  });

  it('bad signature -> 403 and no state change', async () => {
    const spy = warn();
    const f = await household();
    const ph = await phone();
    const o = await outbox({ ...f, phoneId: ph.id }, { status: 'sent' });
    const sid = (await row(o)).provider_id as string;
    for (const r of [
      await status(o, sid, 'delivered', {}, 'some-other-token'),
      await status(o, sid, 'delivered', {}, null),
      await post(`/hooks/twilio/status?o=${o}`, { MessageSid: sid, MessageStatus: 'delivered' }, null, 'AAAA'),
    ]) expect(r.status).toBe(403);
    expect(await post('/hooks/twilio/inbound', { From: ph.e164, Body: 'STOP', MessageSid: 'SMx' }, 'some-other-token').then((r) => r.status)).toBe(403);
    // a signature over different parameters (the body changed after signing)
    const signed = twilioSignature(token, `${BASE}/hooks/twilio/status?o=${o}`, { MessageSid: sid, MessageStatus: 'sent' });
    expect((await post(`/hooks/twilio/status?o=${o}`, { MessageSid: sid, MessageStatus: 'delivered' }, null, signed)).status).toBe(403);
    expect(await row(o)).toMatchObject({ status: 'sent' });
    expect(await callbacks(sid)).toEqual([]);
    expect(spy.mock.calls.filter((c) => c[0] === JSON.stringify({ metric: 'twilio_bad_signature' })).length).toBe(5);
  });

  it('a good signature is accepted and moves the row; the log line carries no number', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = await household();
    const ph = await phone();
    const o = await outbox({ ...f, phoneId: ph.id }, { status: 'accepted' });
    const sid = (await row(o)).provider_id as string;
    expect((await status(o, sid, 'sent')).status).toBe(204);
    expect(await row(o)).toMatchObject({ status: 'sent' });
    expect(JSON.stringify(log.mock.calls)).not.toContain(ph.e164);
  });

  it('signature from the previous token accepted for 10 minutes after rotation, refused after', async () => {
    const before = token;
    token = await rotate('two');
    const f = await household();
    const ph = await phone();
    const o = await outbox({ ...f, phoneId: ph.id }, { status: 'accepted' });
    const sid = (await row(o)).provider_id as string;
    const spy = warn();
    expect((await status(o, sid, 'sent', {}, before)).status).toBe(204); // old token, just rotated
    expect(await row(o)).toMatchObject({ status: 'sent' });
    hooks.now = () => new Date(Date.now() + PREVIOUS_TOKEN_GRACE_MS + 60_000);
    expect((await status(o, sid, 'delivered', {}, before)).status).toBe(403); // old token, grace over
    expect(await row(o)).toMatchObject({ status: 'sent' });
    expect((await status(o, sid, 'delivered', {}, token)).status).toBe(204); // the active token always works
    expect(spy).toHaveBeenCalledTimes(1);
    token = await rotate('three'); // two rotations back is never accepted
    expect((await status(o, sid, 'read', {}, before)).status).toBe(403);
    expect((await status(o, sid, 'read', {}, token)).status).toBe(204);
  });

  it('callbacks out of order (delivered then sent) leave status delivered', async () => {
    const f = await household();
    const ph = await phone();
    const o = await outbox({ ...f, phoneId: ph.id }, { status: 'accepted' });
    const sid = (await row(o)).provider_id as string;
    await status(o, sid, 'delivered').expect(204);
    await status(o, sid, 'sent').expect(204);
    await status(o, sid, 'queued').expect(204);
    expect(await row(o)).toMatchObject({ status: 'delivered' });
    expect(await callbacks(sid)).toEqual(['delivered', 'queued', 'sent']);
    await status(o, sid, 'read').expect(204);
    await status(o, sid, 'delivered').expect(204);
    expect(await row(o)).toMatchObject({ status: 'read' });
  });

  it('failed and undelivered are final unless delivered or read arrives later', async () => {
    const f = await household();
    const ph = await phone();
    const a = await outbox({ ...f, phoneId: ph.id }, { status: 'sent' });
    const sa = (await row(a)).provider_id as string;
    await status(a, sa, 'undelivered', { ErrorCode: '30003' }).expect(204);
    expect(await row(a)).toMatchObject({ status: 'undelivered', last_error: 'twilio_error_30003' });
    await status(a, sa, 'sent').expect(204);
    await status(a, sa, 'failed').expect(204);
    expect(await row(a)).toMatchObject({ status: 'undelivered' });
    await status(a, sa, 'delivered').expect(204);
    expect(await row(a)).toMatchObject({ status: 'delivered' });
    await status(a, sa, 'failed').expect(204); // delivered is not undone
    expect(await row(a)).toMatchObject({ status: 'delivered' });
  });

  it('the same callback twice -> one outbox_callbacks row, one status change', async () => {
    const f = await household();
    const ph = await phone();
    const o = await outbox({ ...f, phoneId: ph.id }, { status: 'accepted' });
    const sid = (await row(o)).provider_id as string;
    await status(o, sid, 'sent').expect(204);
    const first = (await row(o)).updated_at as Date;
    await status(o, sid, 'sent').expect(204);
    expect(await callbacks(sid)).toEqual(['sent']);
    expect((await row(o)).updated_at).toEqual(first);
  });

  it('a callback names its row by ?o=: it attaches the SID to a row that has none; a SID of another row is never reassigned', async () => {
    const f = await household();
    const ph = await phone();
    const stuck = await outbox({ ...f, phoneId: ph.id }, { status: 'awaiting_investigation', sid: null });
    const sid = `SM${randomUUID().replace(/-/g, '')}`;
    await status(stuck, sid, 'sent').expect(204);
    expect(await row(stuck)).toMatchObject({ status: 'sent', provider_id: sid });
    const other = await outbox({ ...f, phoneId: ph.id }, { status: 'accepted' });
    await status(other, sid, 'delivered').expect(204); // another row's SID: refused quietly
    expect(await row(other)).toMatchObject({ status: 'accepted' });
    expect(await row(stuck)).toMatchObject({ status: 'sent' });
    // an unknown row, or an id that is not one, changes nothing and answers 204 (Twilio would only retry)
    await status(outboxId(), 'SM' + 'f'.repeat(32), 'sent').expect(204);
    await status('not-a-uuid', 'SM' + 'e'.repeat(32), 'sent').expect(204);
    // without ?o= the SID finds the row
    await status(null, sid, 'delivered').expect(204);
    expect(await row(stuck)).toMatchObject({ status: 'delivered' });
  });

  it('callback params that are not plain strings (a nested field) are refused like a bad signature', async () => {
    const spy = warn();
    const r = await h.withOrigin(h.http().post('/hooks/twilio/status')).type('form').set('x-twilio-signature', 'whatever').send('MessageSid=SM1&a[b]=c&MessageStatus=sent');
    expect(r.status).toBe(403);
    expect(spy).toHaveBeenCalled();
  });

  it('classifies STOP and START words, and only the whole message', () => {
    for (const w of ['STOP', 'stop', ' Stop. ', 'STOPALL', 'UNSUBSCRIBE', 'cancel', 'End', 'QUIT', 'إيقاف', 'ايقاف', 'الغاء', 'إلغاء']) expect(classifyInbound(w), w).toBe('stop');
    for (const w of ['START', 'yes', 'UNSTOP', 'ابدأ']) expect(classifyInbound(w), w).toBe('start');
    for (const w of ['please stop', 'stop sending me', 'no', 'مرحبا', '', 'STARTED']) expect(classifyInbound(w), w).toBe('other');
  });

  it('STOP on whatsapp through POST /hooks/twilio/inbound withdraws whatsapp only; START restores it', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.person, ph.id);
    await grant(f.person, ph.id);
    const stop = await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, To: 'whatsapp:+970590000001', Body: 'STOP', MessageSid: 'SMstop1' });
    expect(stop.status).toBe(200);
    expect(stop.headers['content-type']).toMatch(/xml/);
    expect(stop.text).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    expect(await canSend(f.person, ph.id, 'whatsapp')).toBe(false);
    expect(await canSend(f.person, ph.id, 'whatsapp', 'digital_id')).toBe(false);
    expect(await canSend(f.person, ph.id, 'sms')).toBe(true);
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'start', MessageSid: 'SMstart1' }).expect(200);
    expect(await canSend(f.person, ph.id, 'whatsapp')).toBe(true);
    expect(await canSend(f.person, ph.id, 'whatsapp', 'digital_id')).toBe(true);
    // a plain SMS STOP is the sms channel
    await post('/hooks/twilio/inbound', { From: ph.e164, Body: 'STOP', MessageSid: 'SMstop2' }).expect(200);
    expect(await canSend(f.person, ph.id, 'sms')).toBe(false);
    expect(await canSend(f.person, ph.id, 'whatsapp')).toBe(true);
  });

  it('STOP is recorded while the country is locked', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.person, ph.id);
    await grant(f.person, ph.id);
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'STOP', MessageSid: 'SMstoplock' }).expect(200);
      expect(await canSend(f.person, ph.id, 'whatsapp')).toBe(false);
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });

  it('STOP and START on an invitation number (no person yet) are recorded on the number itself', async () => {
    const ph = await phone();
    await h.admin(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'Fam',$2,'ar',decode(md5($3) || md5($3), 'hex'),now() + interval '30 days')`, [gz, ph.id, ph.e164]);
    const stopped = async (ch = 'whatsapp') => (await h.admin<{ s: boolean }>(`select app.messaging_number_stopped($1::uuid, $2) as s`, [ph.id, ch]))[0]!.s;
    expect(await stopped()).toBe(false);
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'إيقاف', MessageSid: 'SMinv1' }).expect(200);
    expect(await stopped()).toBe(true);
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'STOP', MessageSid: 'SMinv2' }).expect(200);
    expect(await h.admin(`select 1 from messaging_consents where phone_number_id = $1`, [ph.id])).toHaveLength(1);
    expect(await stopped('sms')).toBe(false);
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'START', MessageSid: 'SMinv3' }).expect(200);
    expect(await stopped()).toBe(false);
  });

  it('"إيقاف" from a number shared by two persons withdraws WhatsApp for both', async () => {
    const a = await household();
    const b = await household();
    const ph = await phone();
    for (const p of [a.person, b.person]) { await link(p, ph.id); await grant(p, ph.id); }
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'إيقاف', MessageSid: 'SMar1' }).expect(200);
    for (const p of [a.person, b.person]) {
      expect(await canSend(p, ph.id, 'whatsapp')).toBe(false);
      expect(await canSend(p, ph.id, 'sms')).toBe(true);
    }
  });

  it('START on a shared number opens follow-up and restores nothing', async () => {
    const a = await household();
    const b = await household();
    const ph = await phone();
    for (const p of [a.person, b.person]) { await link(p, ph.id); await grant(p, ph.id); }
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'STOP', MessageSid: 'SMs1' }).expect(200);
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'START', MessageSid: 'SMs2' }).expect(200);
    for (const p of [a.person, b.person]) expect(await canSend(p, ph.id, 'whatsapp')).toBe(false);
    const ex = await h.admin<Record<string, any>>(`select * from consent_exceptions where phone_number_id = $1`, [ph.id]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ kind: 'start_shared_number', status: 'open', country_id: gz });
    expect(ex[0]!.detail).toMatchObject({ channel: 'whatsapp' });
    // Twilio retrying the same START does not pile up follow-up items
    await post('/hooks/twilio/inbound', { From: `whatsapp:${ph.e164}`, Body: 'START', MessageSid: 'SMs2' }).expect(200);
    expect(await h.admin(`select 1 from consent_exceptions where phone_number_id = $1`, [ph.id])).toHaveLength(1);
  });

  it('any other reply is stored for the Messages page, once per SID, and answered with nothing to send', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.person, ph.id);
    const params = { From: `whatsapp:${ph.e164}`, Body: 'شكرا لكم', MessageSid: 'SMhello1' };
    for (let i = 0; i < 2; i++) expect((await post('/hooks/twilio/inbound', params)).text).toContain('<Response></Response>');
    const rows = await h.admin<Record<string, any>>(`select * from inbound_messages where sid = 'SMhello1'`); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ country_id: gz, channel: 'whatsapp', from_e164: ph.e164, body: 'شكرا لكم' });
    expect(await canSend(f.person, ph.id, 'whatsapp')).toBe(false); // no consent was ever granted, and a reply grants none
    // a number nobody knows: kept with no country; a message that is not from a number: ignored
    await post('/hooks/twilio/inbound', { From: '+970599999999', Body: 'hi', MessageSid: 'SMhello2' }).expect(200);
    expect((await h.admin<Record<string, any>>(`select country_id from inbound_messages where sid = 'SMhello2'`))[0]).toMatchObject({ country_id: null }); // eslint-disable-line @typescript-eslint/no-explicit-any
    await post('/hooks/twilio/inbound', { From: 'not a number', Body: 'hi', MessageSid: 'SMhello3' }).expect(200);
    expect(await h.admin(`select 1 from inbound_messages where sid = 'SMhello3'`)).toHaveLength(0);
  });

  // ---- manual actions

  describe('manual resend and other channel', () => {
    const asCountry = (r: ReturnType<H['post']>, country = gz) => r.set('x-country-id', country);
    const fam = async () => {
      const f = await household();
      const ph = await phone();
      await link(f.person, ph.id);
      await grant(f.person, ph.id);
      await h.admin(`update messaging_config set global_paused = false where id = 1`);
      await h.admin(`update countries set settings = settings || '{"messagingPaused": false}'::jsonb where id = $1`, [gz]);
      return { ...f, phoneId: ph.id };
    };
    const resend = (id: string, actionId: string, c: Session = worker, country = gz) => asCountry(h.post(`/api/messages/${id}/resend`, c, { actionId }), country);

    it('manual resend twice with the same actionId -> one new row', async () => {
      const f = await fam();
      const o = await outbox(f, { status: 'undelivered' });
      const actionId = randomUUID();
      const a = await resend(o, actionId);
      const b = await resend(o, actionId);
      expect(a.status).toBe(201);
      expect(b.body.outboxId).toBe(a.body.outboxId);
      expect(a.body).toMatchObject({ status: 'queued' });
      const rows = await h.admin<Record<string, any>>(`select * from outbox_messages where idempotency_key like $1`, [`manual:${o}:%`]); // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ idempotency_key: `manual:${o}:${actionId}`, channel: 'whatsapp', person_id: f.person, household_id: f.hh, purpose: 'application_received' });
      const second = await resend(o, randomUUID()); // another click is another message
      expect(second.body.outboxId).not.toBe(a.body.outboxId);
    });

    it('is refused while the original is not final, and for another country or a viewer', async () => {
      const f = await fam();
      for (const s of ['accepted', 'sent', 'awaiting_investigation', 'processing']) {
        const o = await outbox(f, { status: s });
        const r = await resend(o, randomUUID());
        expect(r.status, s).toBe(409);
        expect(r.body).toMatchObject({ error: 'message_not_final', params: { status: s } });
      }
      const done = await outbox(f, { status: 'delivered' });
      expect((await resend(done, randomUUID(), viewer)).status).toBe(403);
      expect((await resend(done, randomUUID(), worker, eg)).status).toBe(403); // the worker has no role in Egypt
      const r = await resend(randomUUID(), randomUUID());
      expect(r.status).toBe(404);
      expect(r.body.error).toBe('message_not_found');
      expect((await resend(done, 'not-a-uuid')).status).toBe(422);
    });

    it('send-other-channel: key channel:<id>:<channel>, once, and only for the other channel', async () => {
      const f = await fam();
      const o = await outbox(f, { status: 'failed' });
      const send = (channel: string) => asCountry(h.post(`/api/messages/${o}/send-other-channel`, worker, { channel }));
      const a = await send('sms');
      const b = await send('sms');
      expect(a.status).toBe(201);
      expect(b.body.outboxId).toBe(a.body.outboxId);
      expect(await h.admin(`select 1 from outbox_messages where idempotency_key = $1`, [`channel:${o}:sms`])).toHaveLength(1);
      expect((await row(a.body.outboxId)).channel).toBe('sms');
      const same = await send('whatsapp');
      expect(same.status).toBe(422);
      expect(same.body).toMatchObject({ error: 'message_action_unsupported', params: { reason: 'same_channel' } });
      expect((await send('email')).status).toBe(422);
    });

    it('no consent on the other channel -> a suppressed row that says why, not an error', async () => {
      const f = await household();
      const ph = await phone();
      await link(f.person, ph.id);
      await grant(f.person, ph.id, gz, '{application_updates}', '{whatsapp}');
      const o = await outbox({ ...f, phoneId: ph.id }, { status: 'undelivered' });
      const r = await asCountry(h.post(`/api/messages/${o}/send-other-channel`, worker, { channel: 'sms' }));
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'suppressed', reason: 'no_consent' });
    });
  });
});

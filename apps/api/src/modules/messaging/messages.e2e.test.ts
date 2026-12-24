import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('Messages page API', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let gzStaff: Session;
  let egStaff: Session;
  let sysAdmin: Session;
  let noPerm: Session;
  let n = 0;
  const at = (r: ReturnType<H['get']>, country: string) => r.set('x-country-id', country);
  const list = (s: Session, country: string, query = '') => at(h.get(`/api/messages${query}`, s), country);

  const family = async (country: string, ref: string) => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [country, ref]))[0]!.id;
    const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Amal Secret','1985-01-01','female') returning id`, [country, hh]))[0]!.id;
    const e164 = `+97059${String(++n).padStart(3, '0')}4412`;
    const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phone]);
    return { hh, person, phone, e164, country };
  };
  type Fam = Awaited<ReturnType<typeof family>>;
  const message = async (f: Fam, o: { status?: string; channel?: string; purpose?: string; sid?: string | null; reason?: string | null; createdAt?: string; cost?: number | null } = {}) =>
    (await h.admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, provider_id, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, suppress_reason, cost_micros, created_at, sent_at)
       values ($1,$2,'household','application_received','{"linkRef":"digital:11111111-1111-4111-8111-111111111111","firstName":"Amal"}'::jsonb,$3,$4,$5,$6,'ar','phone',$7,$8,$9,$10,$11,$12, now()) returning id`,
      [`k:${randomUUID()}`, o.channel ?? 'whatsapp', o.status ?? 'delivered', o.sid === undefined ? `SM${randomUUID().replace(/-/g, '')}` : o.sid, o.purpose ?? 'application_received', f.country, f.phone, f.hh, f.person, o.reason ?? null, o.cost ?? null, o.createdAt ?? new Date().toISOString()]))[0]!.id;
  const clear = () => h.admin(`delete from outbox_callbacks; delete from outbox_messages; delete from inbound_messages`);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    gzStaff = await h.login(await h.newUser([[gz, 'country_manager']]));
    egStaff = await h.login(await h.newUser([[eg, 'country_manager']]));
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    noPerm = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('every route is guarded; a user without the messages permission gets 403', async () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
    const r = await list(noPerm, gz);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'messages' });
  });

  it('country-scoped staff see only their country\'s messages', async () => {
    await clear();
    const a = await family(gz, 'TP-GZ-00001');
    const b = await family(eg, 'TP-EG-00001');
    const mine = await message(a);
    const theirs = await message(b);
    const res = await list(gzStaff, gz).expect(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual([mine]);
    expect(res.body.items[0]).toMatchObject({ householdRef: 'TP-GZ-00001', purpose: 'application_received', channel: 'whatsapp', status: 'delivered' });
    // another country's workspace: no role there
    expect((await list(gzStaff, eg)).status).toBe(403);
    expect((await at(h.get(`/api/messages/${theirs}`, gzStaff), gz)).status).toBe(404);
    expect((await at(h.get(`/api/messages/${theirs}`, gzStaff), gz)).body.error).toBe('message_not_found');
    expect((await list(egStaff, eg).expect(200)).body.items.map((m: { id: string }) => m.id)).toEqual([theirs]);
    // the countryId filter must be the working country
    expect((await list(gzStaff, gz, `?countryId=${eg}`)).status).toBe(403);
    expect((await list(gzStaff, gz, `?countryId=${gz}`)).status).toBe(200);
  });

  it('message bodies, variables and full numbers are never returned', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00002');
    const id = await message(f, { sid: 'SMsecret1', status: 'failed' });
    await h.admin(`insert into outbox_callbacks (sid, status) values ('SMsecret1','sent'), ('SMsecret1','failed')`);
    const l = await list(gzStaff, gz).expect(200);
    const d = await at(h.get(`/api/messages/${id}`, gzStaff), gz).expect(200);
    for (const text of [JSON.stringify(l.body), JSON.stringify(d.body)]) {
      expect(text).not.toContain(f.e164);
      expect(text).not.toContain("linkRef");
      expect(text).not.toContain('Amal');
      expect(text).not.toContain('vars');
      expect(text).not.toContain('"body"');
    }
    expect(l.body.items[0].maskedPhone).toBe('+970 59 ••• 4412');
  });

  it('summary: this month, families only, one country, with the quiet hours and the senders', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00021');
    await message(f, { status: 'read', cost: 5000 });
    await message(f, { status: 'delivered', channel: 'sms', purpose: 'distribution_reminder', cost: 38000 });
    await message(f, { status: 'failed', purpose: 'distribution_reminder', cost: 0 });
    const old = await message(f, { status: 'delivered', cost: 9000 });
    await h.admin(`update outbox_messages set sent_at = now() - interval '40 days' where id = $1`, [old]);
    const waiting = await message(f, { status: 'queued', sid: null });
    await h.admin(`update outbox_messages set sent_at = null where id = $1`, [waiting]);
    const refused = await message(f, { status: 'failed', sid: null, cost: 0 }); // never accepted by the provider: failed, not sent
    await h.admin(`update outbox_messages set sent_at = null where id = $1`, [refused]);
    await message(await family(eg, 'TP-EG-00021'));
    const get = (s: Session, country: string) => at(h.get('/api/messages/summary', s), country);

    const before = (await get(gzStaff, gz).expect(200)).body;
    expect(before).toMatchObject({
      sent: 3, delivered: 2, failed: 2, whatsapp: 2, sms: 1, costMicros: 43000,
      sentByPurpose: { application_received: 1, distribution_reminder: 2 }, quietStart: '21:00', quietEnd: '07:00',
      providers: { whatsapp: 'not_set', sms: 'not_set' },
    });
    await h.admin(`insert into twilio_senders (sid, kind, address, state) values ('XEsum1','whatsapp','whatsapp:+15550001111','available'), ('PNsum1','sms_number','+15550001111','missing')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEsum1','PNsum1')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false`);
    const after = (await get(gzStaff, gz).expect(200)).body;
    expect(after).toMatchObject({ paused: false, countryLocked: false, providers: { whatsapp: 'connected', sms: 'unavailable' } });
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      expect((await get(sysAdmin, gz).expect(200)).body).toMatchObject({ paused: false, countryLocked: true });
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
    expect(JSON.stringify(after)).not.toContain('+1555');
    await h.admin(`update messaging_config set global_paused = true`);
    expect((await get(gzStaff, gz).expect(200)).body.paused).toBe(true);
    await h.admin(`delete from messaging_country_senders where country_id = $1`, [gz]);

    expect((await get(noPerm, gz)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'messages' });
    expect((await get(gzStaff, eg)).status).toBe(403);
  });

  it('staff email rows (including the admin test message) are not in the family list or its detail', async () => {
    await clear();
    const admin = (await h.admin<{ id: string }>(`select id from users limit 1`))[0]!.id;
    const staffRow = (await h.admin<{ id: string }>(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars, status, country_id) values ($1,'email','staff',$2,'test_message','{}','sent',$3) returning id`,
      [`k:${randomUUID()}`, admin, gz]))[0]!.id;
    expect((await list(gzStaff, gz).expect(200)).body.items).toEqual([]);
    expect((await at(h.get(`/api/messages/${staffRow}`, gzStaff), gz)).status).toBe(404);
  });

  it('tabs: awaiting_investigation is under Needs attention with outcomeUnknown, not final, and no actions', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00003');
    const ids = {
      sent: await message(f, { status: 'sent' }),
      read: await message(f, { status: 'read' }),
      queued: await message(f, { status: 'queued', sid: null }),
      processing: await message(f, { status: 'processing', sid: null }),
      failed: await message(f, { status: 'failed' }),
      unknown: await message(f, { status: 'awaiting_investigation' }),
      dup: await message(f, { status: 'suppressed', sid: null, reason: 'duplicate_recent' }),
      noConsent: await message(f, { status: 'suppressed', sid: null, reason: 'no_consent' }),
    };
    const ids_of = async (tab: string) => (await list(gzStaff, gz, `?tab=${tab}`).expect(200)).body.items.map((m: { id: string }) => m.id).sort();
    expect(await ids_of('sent')).toEqual([ids.sent, ids.read].sort());
    expect(await ids_of('queued')).toEqual([ids.queued, ids.processing].sort());
    expect(await ids_of('attention')).toEqual([ids.failed, ids.unknown, ids.dup, ids.noConsent].sort());
    const rows = new Map<string, Record<string, unknown>>((await list(gzStaff, gz, '?tab=attention').expect(200)).body.items.map((m: { id: string }) => [m.id, m]));
    expect(rows.get(ids.unknown)).toMatchObject({ status: 'awaiting_investigation', outcomeUnknown: true, final: false, canResend: false, canSendOtherChannel: false });
    expect(rows.get(ids.failed)).toMatchObject({ final: true, canResend: true, canSendOtherChannel: true });
    expect(rows.get(ids.dup)).toMatchObject({ final: true, suppressReason: 'duplicate_recent', canResend: false });
    expect(rows.get(ids.noConsent)).toMatchObject({ suppressReason: 'no_consent', canResend: true });
    expect(rows.get(ids.noConsent)).toMatchObject({ maskedPhone: '+970 59 ••• 4412' });
    expect(rows.get(ids.sent)).toBeUndefined();
  });

  it('filters: status, purpose, channel, dates; a status outside its tab is empty', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00004');
    const old = await message(f, { status: 'delivered', createdAt: '2026-11-01T10:00:00Z', purpose: 'invitation' });
    const sms = await message(f, { status: 'delivered', channel: 'sms', createdAt: '2026-12-05T10:00:00Z' });
    const ids = async (q: string) => (await list(gzStaff, gz, q).expect(200)).body.items.map((m: { id: string }) => m.id);
    expect(await ids('?purpose=invitation')).toEqual([old]);
    expect(await ids('?channel=sms')).toEqual([sms]);
    expect(await ids('?from=2026-12-01')).toEqual([sms]);
    expect(await ids('?to=2026-11-01')).toEqual([old]); // the day itself is included
    expect(await ids('?status=delivered')).toHaveLength(2);
    expect(await ids('?tab=attention&status=delivered')).toEqual([]);
    expect((await list(gzStaff, gz, '?status=bogus')).status).toBe(422);
    expect((await list(gzStaff, gz, '?from=yesterday')).status).toBe(422);
  });

  it('pages newest first without skipping or repeating rows', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00005');
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push(await message(f, { createdAt: `2026-12-0${i + 1}T10:00:00.123456Z` }));
    const seen: string[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const r = (await list(gzStaff, gz, `?limit=2${cursor}`).expect(200)).body;
      seen.push(...r.items.map((m: { id: string }) => m.id));
      if (!r.nextCursor) break;
      cursor = `&cursor=${r.nextCursor}`;
    }
    expect(seen).toEqual([...made].reverse());
    expect((await list(gzStaff, gz, '?cursor=garbage')).status).toBe(422);
  });

  it('detail: the timeline comes from the callbacks, oldest first, and links a fallback', async () => {
    await clear();
    const f = await family(gz, 'TP-GZ-00006');
    const id = await message(f, { sid: 'SMtimeline', status: 'undelivered', createdAt: '2026-12-10T09:00:00Z', cost: 5000 });
    await h.admin(`update outbox_messages set sent_at = '2026-12-10T09:00:05Z', reconciled_at = '2026-12-10T09:30:00Z' where id = $1`, [id]);
    await h.admin(`insert into outbox_callbacks (sid, status, received_at) values ('SMtimeline','accepted','2026-12-10T09:00:06Z'), ('SMtimeline','undelivered','2026-12-10T09:00:20Z')`);
    const fb = await message(f, { channel: 'sms', status: 'queued', sid: null });
    await h.admin(`update outbox_messages set fallback_of = $1, created_at = '2026-12-10T09:01:00Z' where id = $2`, [id, fb]);
    const d = (await at(h.get(`/api/messages/${id}`, gzStaff), gz).expect(200)).body;
    expect(d.costMicros).toBe(5000);
    expect(d.timeline.map((e: { kind: string; status?: string }) => e.status ?? e.kind)).toEqual(['queued', 'handed_over', 'accepted', 'undelivered', 'fallback', 'confirmed']);
    expect(d.timeline.find((e: { kind: string }) => e.kind === 'fallback')).toMatchObject({ channel: 'sms', messageId: fb });
    expect((await at(h.get(`/api/messages/${randomUUID()}`, gzStaff), gz)).status).toBe(404);
    expect((await at(h.get('/api/messages/not-a-uuid', gzStaff), gz)).status).toBe(422);
  });

  describe('replies', () => {
    const reply = (sid: string, country: string | null, body: string, e164 = '+970591114412') =>
      h.admin(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ($1,$2,'whatsapp',$3,$4)`, [sid, country, e164, body]);
    const bodies = async (s: Session, country: string) => (await at(h.get('/api/messages/replies', s), country).expect(200)).body.items.map((r: { body: string }) => r.body);

    it('country staff see their country\'s replies masked, never another country\'s or an unknown number\'s', async () => {
      await clear();
      await reply('SMr1', gz, 'thank you');
      await reply('SMr2', eg, 'egypt reply');
      await reply('SMr3', null, 'who is this');
      expect(await bodies(gzStaff, gz)).toEqual(['thank you']);
      expect(await bodies(egStaff, eg)).toEqual(['egypt reply']);
      const r = (await at(h.get('/api/messages/replies', gzStaff), gz).expect(200)).body.items[0];
      expect(r).toMatchObject({ maskedPhone: '+970 59 ••• 4412', unknownNumber: false, channel: 'whatsapp' });
      expect(JSON.stringify(r)).not.toContain('+970591114412');
    });

    it('a System Admin also sees the replies from unknown numbers, masked', async () => {
      await clear();
      await reply('SMr4', gz, 'known');
      await reply('SMr5', null, 'unknown');
      const res = (await at(h.get('/api/messages/replies', sysAdmin), gz).expect(200)).body;
      expect(res.items.map((r: { body: string }) => r.body).sort()).toEqual(['known', 'unknown']);
      const unk = res.items.find((r: { body: string }) => r.body === 'unknown');
      expect(unk).toMatchObject({ unknownNumber: true, maskedPhone: '+970 59 ••• 4412' });
      expect(JSON.stringify(res)).not.toContain('+970591114412');
    });

    it('replies page by id, newest first', async () => {
      await clear();
      for (let i = 1; i <= 3; i++) await reply(`SMp${i}`, gz, `r${i}`);
      const first = (await at(h.get('/api/messages/replies?limit=2', gzStaff), gz).expect(200)).body;
      expect(first.items.map((r: { body: string }) => r.body)).toEqual(['r3', 'r2']);
      const next = (await at(h.get(`/api/messages/replies?limit=2&cursor=${first.nextCursor}`, gzStaff), gz).expect(200)).body;
      expect(next.items.map((r: { body: string }) => r.body)).toEqual(['r1']);
      expect(next.nextCursor).toBeNull();
      expect((await at(h.get('/api/messages/replies?cursor=zz', gzStaff), gz)).status).toBe(422);
    });
  });

  it('templates: language, state and what this country uses each for; no template text', async () => {
    await h.admin(`delete from messaging_mappings; delete from twilio_templates`);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, body, whatsapp_state) values ('HXa','invite_ar','ar','{1}','Hello {{1}}','approved'), ('HXb','invite_en','en','{1}',null,'pending')`);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'invitation','ar','HXa')`, [gz]);
    const res = (await at(h.get('/api/messaging/templates', gzStaff), gz).expect(200)).body;
    expect(res).toEqual([
      { contentSid: 'HXa', name: 'invite_ar', language: 'ar', variables: ['1'], whatsappState: 'approved', usedFor: [{ purpose: 'invitation', language: 'ar' }] },
      { contentSid: 'HXb', name: 'invite_en', language: 'en', variables: ['1'], whatsappState: 'pending', usedFor: [] },
    ]);
    expect((await at(h.get('/api/messaging/templates', egStaff), eg).expect(200)).body[0].usedFor).toEqual([]);
    expect((await at(h.get('/api/messaging/templates', noPerm), gz)).status).toBe(403);
  });
});

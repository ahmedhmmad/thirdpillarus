import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TemplateRecord } from '@bms/messaging';
import { startHarness } from '../../../test/harness';

const SID = { accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32) };
const creds = (tag: string, expectedConfigVersion: number) => ({
  ...SID, apiKeySecret: `api-secret-${tag}-0000`, authToken: `auth-token-${tag}-1111`, turnstileSiteKey: 'site-key', turnstileSecret: `turnstile-${tag}-2222`, expectedConfigVersion,
});
const tpl = (contentSid: string, whatsappState: TemplateRecord['whatsappState'], language = 'ar'): TemplateRecord =>
  ({ contentSid, name: `name-${contentSid}`, language, variables: ['1', '2'], body: 'Hello {{1}}', whatsappState });
const WA = { sid: 'XEwhatsapp', kind: 'whatsapp', address: '+970590000001' } as const;
const SMS = { sid: 'PNsms', kind: 'sms_number', address: '+970590000002' } as const;

describe('messaging settings API', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let admin: Awaited<ReturnType<typeof h.login>>;
  let gz: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`delete from messaging_mappings`);
    await h.admin(`delete from messaging_country_senders`);
    await h.admin(`delete from twilio_senders`);
    await h.admin(`delete from twilio_templates`);
    await h.admin(`delete from messaging_config_history`);
    await h.admin(`update messaging_config set account_sid = null, api_key_sid = null, turnstile_site_key = null,
      api_key_secret_version = null, auth_token_version = null, turnstile_secret_version = null,
      api_key_secret_mask = null, auth_token_mask = null, turnstile_secret_mask = null, config_version = 0, global_paused = true,
      last_synced_at = null, last_error = null where id = 1`);
    h.twilio.accept();
    h.secretStore.reset();
  });

  const save = (tag = 'one', v = 0) => h.put('/api/messaging/settings/credentials', admin, creds(tag, v));
  const putMappings = (body: object) => h.put('/api/messaging/settings/mappings', admin, body);
  const mappingRows = async () => JSON.stringify(await h.admin(`select * from messaging_mappings order by country_id, purpose, language`))
    + JSON.stringify(await h.admin(`select * from messaging_country_senders order by country_id`));

  it('a non System Admin gets 403 with the permission named, on every route', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    const calls = [
      h.get('/api/messaging/settings', cm),
      h.put('/api/messaging/settings/credentials', cm, creds('x', 0)),
      h.post('/api/messaging/settings/test-connection', cm),
      h.post('/api/messaging/settings/sync', cm),
      h.put('/api/messaging/settings/mappings', cm, { countryId: gz, whatsappSenderSid: null, smsSenderSid: null, mappings: [] }),
      h.post('/api/messaging/settings/rollback', cm, { historyId: '1', expectedConfigVersion: 0 }),
      h.put('/api/messaging/settings/paused', cm, { paused: false }),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'permission_denied', missingPermission: 'messaging_settings' });
    }
    expect((await h.admin<{ config_version: string }>(`select config_version from messaging_config`))[0]!.config_version).toBe('0');
  });

  it('GET returns masks only, never a secret', async () => {
    await save('plant').expect(200);
    const res = await h.get('/api/messaging/settings', admin).expect(200);
    expect(res.body).toMatchObject({ configVersion: 1, accountSid: SID.accountSid, apiKeySecretMask: '0000', authTokenMask: '1111', globalPaused: true, flags: [] });
    expect(JSON.stringify(res.body)).not.toContain('api-secret-plant');
    expect(JSON.stringify(res.body)).not.toContain('auth-token-plant');
  });

  it('Turnstile keys save on their own when no Twilio field is given: Twilio is not asked and the Twilio set stays empty', async () => {
    h.twilio.refuseAuthToken(401); // any Twilio check would fail
    const res = await h.put('/api/messaging/settings/credentials', admin, { turnstileSiteKey: '1x00000000000000000000AA', turnstileSecret: 'turnstile-only-3333', expectedConfigVersion: 0 }).expect(200);
    expect(res.body).toMatchObject({ configVersion: 1, accountSid: null, apiKeySid: null, apiKeySecretMask: null, authTokenMask: null, turnstileSiteKey: '1x00000000000000000000AA', turnstileSecretMask: '3333' });
    expect(h.secretStore.latestVersion('/bms/turnstile/secret')).toBe(1);
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(0);
    expect(JSON.stringify(res.body)).not.toContain('turnstile-only-3333');
  });

  it('Turnstile-only save after a Twilio set exists keeps that set; nothing to save, or half a Twilio set, is credentials_incomplete', async () => {
    await save('keep').expect(200);
    const res = await h.put('/api/messaging/settings/credentials', admin, { ...SID, turnstileSecret: 'turnstile-next-4444', expectedConfigVersion: 1 }).expect(200);
    expect(res.body).toMatchObject({ configVersion: 2, accountSid: SID.accountSid, apiKeySecretMask: '0000', authTokenMask: '1111', turnstileSecretMask: '4444' });
    await h.put('/api/messaging/settings/credentials', admin, { expectedConfigVersion: 2 }).expect(422);
    const half = await h.put('/api/messaging/settings/credentials', admin, { authToken: 'auth-token-half-1111', expectedConfigVersion: 2 }).expect(422);
    expect(half.body).toMatchObject({ error: 'credentials_incomplete' });
  });

  it('save: a valid API key with a wrong Auth Token is refused with auth_token_invalid', async () => {
    h.twilio.revoke('auth-token-wrong-1111');
    const res = await save('wrong').expect(422);
    expect(res.body.error).toBe('auth_token_invalid');
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(0);
  });

  it('a Twilio 429 or 408 is twilio_unreachable, not an invalid credential (API key and Auth Token alike)', async () => {
    for (const status of [429, 408]) {
      h.twilio.accept().refuse('content', status);
      expect((await save('rate').expect(503)).body.error).toBe('twilio_unreachable');
      h.twilio.accept().refuseAuthToken(status);
      expect((await save('rate').expect(503)).body.error).toBe('twilio_unreachable');
    }
    expect(h.secretStore.latestVersion('/bms/twilio/api-key-secret')).toBe(0);
    h.twilio.accept().refuse('content', 403);
    expect((await save('rate').expect(422)).body.error).toBe('credentials_invalid');
  });

  it('test-connection names the endpoint the API key cannot use, with what to do, and changes nothing', async () => {
    await save('tc').expect(200);
    h.twilio.refuse('content', 403);
    const before = (await h.admin(`select config_version from messaging_config`))[0];
    const res = await h.post('/api/messaging/settings/test-connection', admin).expect(200);
    expect(res.body).toMatchObject({ ok: false, authToken: { ok: true }, signatureOk: true });
    expect(res.body.apiKey.filter((r: { ok: boolean }) => !r.ok)).toEqual([
      { endpoint: 'content', ok: false, status: 403, hint: 'This API key cannot read message templates. Give it Content read access in Twilio.' },
    ]);
    expect((await h.admin(`select config_version from messaging_config`))[0]).toEqual(before);
    h.twilio.accept().refuse('messages', 429);
    expect((await h.post('/api/messaging/settings/test-connection', admin).expect(503)).body.error).toBe('twilio_unreachable');
  });

  it('test-connection fails when the key cannot read WhatsApp senders, which the sync would need', async () => {
    await save('wa').expect(200);
    h.twilio.refuse('whatsapp_senders', 403);
    const res = await h.post('/api/messaging/settings/test-connection', admin).expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.apiKey.filter((r: { ok: boolean }) => !r.ok)).toEqual([
      { endpoint: 'whatsapp_senders', ok: false, status: 403, hint: 'This API key cannot read WhatsApp senders. Give it Messaging read access in Twilio.' },
    ]);
    expect((await save('wa2', 1).expect(422)).body).toMatchObject({ error: 'credentials_invalid', params: { endpoints: 'whatsapp_senders' } });
  });

  it('test-connection and sync before any credentials say what is missing', async () => {
    expect((await h.post('/api/messaging/settings/test-connection', admin).expect(422)).body.error).toBe('credentials_incomplete');
    expect((await h.post('/api/messaging/settings/sync', admin).expect(422)).body.error).toBe('credentials_incomplete');
  });

  it('saving credentials syncs, so senders and templates are there at once', async () => {
    h.twilio.senders = [WA, SMS];
    h.twilio.templates = [tpl('HX1', 'approved')];
    const res = await save('sync').expect(200);
    expect(res.body.lastSyncedAt).not.toBeNull();
    const got = await h.get('/api/messaging/settings', admin).expect(200);
    expect(got.body.senders.map((s: { sid: string }) => s.sid).sort()).toEqual(['PNsms', 'XEwhatsapp']);
    expect(got.body.templates).toMatchObject([{ contentSid: 'HX1', whatsappState: 'approved', variables: ['1', '2'], body: 'Hello {{1}}' }]);
  });

  it('sync marks a vanished sender missing and a rejected template rejected, and leaves messaging_mappings byte-identical', async () => {
    h.twilio.senders = [WA, SMS];
    h.twilio.templates = [tpl('HX1', 'approved'), tpl('HX2', 'approved', 'en'), tpl('HX3', 'approved')];
    await save('keep').expect(200);
    await putMappings({
      countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: SMS.sid,
      mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }, { purpose: 'invitation', language: 'en', contentSid: 'HX2' }],
    }).expect(200);
    const before = await mappingRows();

    h.twilio.senders = [SMS]; // the WhatsApp sender vanished
    h.twilio.templates = [tpl('HX1', 'rejected'), tpl('HX2', 'approved', 'en')]; // HX1 rejected, HX3 gone
    const res = await h.post('/api/messaging/settings/sync', admin).expect(200);
    expect(res.body).toMatchObject({ ok: true, senders: 1, templates: 2, sendersMissing: 1, templatesMissing: 1 });

    const state = async (t: string, c: string, k: string, v: string) => (await h.admin<Record<string, string>>(`select ${c} as s from ${t} where ${k} = $1`, [v]))[0]!.s;
    expect(await state('twilio_senders', 'state', 'sid', WA.sid)).toBe('missing');
    expect(await state('twilio_senders', 'state', 'sid', SMS.sid)).toBe('available');
    expect(await state('twilio_templates', 'whatsapp_state', 'content_sid', 'HX1')).toBe('rejected');
    expect(await state('twilio_templates', 'whatsapp_state', 'content_sid', 'HX3')).toBe('missing');
    expect(await mappingRows()).toBe(before);
  });

  it('GET flags the mapping that points to the rejected template, and every mapping of a country whose sender went missing', async () => {
    h.twilio.senders = [WA, SMS];
    h.twilio.templates = [tpl('HX1', 'approved'), tpl('HX2', 'approved', 'en')];
    await save('flag').expect(200);
    await putMappings({
      countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: SMS.sid,
      mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }, { purpose: 'invitation', language: 'en', contentSid: 'HX2' }],
    }).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.flags).toEqual([]);

    h.twilio.templates = [tpl('HX1', 'rejected'), tpl('HX2', 'approved', 'en')];
    await h.post('/api/messaging/settings/sync', admin).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.flags.filter((x: { countryId: string }) => x.countryId === gz)).toEqual([
      { countryId: gz, purpose: 'invitation', language: 'ar', kind: 'template', ref: 'HX1', state: 'rejected' },
    ]);

    h.twilio.senders = [SMS];
    await h.post('/api/messaging/settings/sync', admin).expect(200);
    const flags = (await h.get('/api/messaging/settings', admin).expect(200)).body.flags.filter((x: { countryId: string }) => x.countryId === gz) as Array<{ kind: string; language: string }>;
    expect(flags.map((f) => `${f.kind}/${f.language}`).sort()).toEqual(['template/ar', 'whatsapp_sender/null']);
  });

  it('GET flags a mapped sender that is not available even when the country has no purpose mappings', async () => {
    h.twilio.senders = [WA, SMS];
    await save('nomap').expect(200);
    await putMappings({ countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: SMS.sid, mappings: [] }).expect(200);
    h.twilio.senders = [SMS];
    await h.post('/api/messaging/settings/sync', admin).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.flags.filter((x: { countryId: string }) => x.countryId === gz)).toEqual([
      { countryId: gz, purpose: null, language: null, kind: 'whatsapp_sender', ref: WA.sid, state: 'missing' },
    ]);
  });

  it('mappings: an unapproved template or an unavailable sender is refused naming it; one already in place is not re-checked', async () => {
    h.twilio.senders = [WA, SMS, { sid: 'XEold', kind: 'whatsapp', address: '+1' }];
    h.twilio.templates = [tpl('HX1', 'approved'), tpl('HX2', 'pending', 'en')];
    await save('map').expect(200);
    const base = { countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: SMS.sid };
    const bad = await putMappings({ ...base, mappings: [{ purpose: 'invitation', language: 'en', contentSid: 'HX2' }] }).expect(422);
    expect(bad.body).toMatchObject({ error: 'mapping_template_unusable', params: { purpose: 'invitation', language: 'en', state: 'pending' } });
    expect((await putMappings({ ...base, mappings: [{ purpose: 'invitation', language: 'en', contentSid: 'HX-nope' }] }).expect(422)).body.params.state).toBe('unknown');
    expect((await putMappings({ ...base, smsSenderSid: WA.sid, mappings: [] }).expect(422)).body).toMatchObject({ error: 'mapping_sender_unusable', params: { sender: WA.sid } });
    expect(await h.admin(`select 1 from messaging_mappings`)).toHaveLength(0);

    await putMappings({ ...base, mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }] }).expect(200);
    h.twilio.senders = [WA, SMS]; // XEold vanished
    h.twilio.templates = [tpl('HX1', 'rejected')];
    await h.post('/api/messaging/settings/sync', admin).expect(200);
    // saving the same mapping again (to change something else) works although its template is rejected now
    await putMappings({ ...base, mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }, { purpose: 'application_received', language: 'ar', contentSid: 'HX1' }] }).expect(422);
    await putMappings({ ...base, smsSenderSid: null, mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }] }).expect(200);
    expect((await h.admin(`select sms_sender_sid from messaging_country_senders where country_id = $1`, [gz]))[0]).toEqual({ sms_sender_sid: null });
  });

  it('mappings: a template never submitted to WhatsApp saves; it is flagged only where a WhatsApp sender would need it', async () => {
    h.twilio.senders = [WA, SMS];
    h.twilio.templates = [tpl('HXsms', 'not_submitted', 'en')];
    await save('smsonly').expect(200);
    const m = [{ purpose: 'invitation', language: 'en', contentSid: 'HXsms' }];
    await putMappings({ countryId: gz, whatsappSenderSid: null, smsSenderSid: SMS.sid, mappings: m }).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.flags).toEqual([]);
    await putMappings({ countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: SMS.sid, mappings: m }).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.flags).toEqual([
      { countryId: gz, purpose: 'invitation', language: 'en', kind: 'template', ref: 'HXsms', state: 'not_submitted' },
    ]);
  });

  it('mappings: templates saved for one country apply to every country; senders stay per country', async () => {
    const eg = h.country('EG');
    const admin2 = await h.login(await h.newUser([[gz, 'system_admin'], [eg, 'system_admin']]));
    h.twilio.senders = [WA, SMS];
    h.twilio.templates = [tpl('HX1', 'approved')];
    await save('global').expect(200);
    await h.put('/api/messaging/settings/mappings', admin2, { countryId: gz, whatsappSenderSid: WA.sid, smsSenderSid: null, mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }] }).expect(200);
    const rows = await h.admin<{ country_id: string; content_sid: string }>(`select country_id, content_sid from messaging_mappings order by country_id`);
    expect(rows.map((r) => r.country_id)).toEqual(expect.arrayContaining([gz, eg]));
    expect(rows.every((r) => r.content_sid === 'HX1')).toBe(true);
    // a country with no sender takes the one chosen; a country's own choice stays
    const senders = await h.admin<{ country_id: string; whatsapp_sender_sid: string | null }>(`select country_id, whatsapp_sender_sid from messaging_country_senders`);
    expect(senders.find((s) => s.country_id === eg)?.whatsapp_sender_sid).toBe(WA.sid);
    await h.put('/api/messaging/settings/mappings', admin2, { countryId: eg, whatsappSenderSid: null, smsSenderSid: SMS.sid, mappings: [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }] }).expect(200);
    const after = await h.admin<{ country_id: string; whatsapp_sender_sid: string | null; sms_sender_sid: string | null }>(`select * from messaging_country_senders`);
    expect(after.find((s) => s.country_id === gz)).toMatchObject({ whatsapp_sender_sid: WA.sid, sms_sender_sid: null });
    expect(after.find((s) => s.country_id === eg)).toMatchObject({ whatsapp_sender_sid: null, sms_sender_sid: SMS.sid });
  });

  it('mappings: bad bodies and a country outside the session are refused', async () => {
    const base = { countryId: gz, whatsappSenderSid: null, smsSenderSid: null };
    const dup = [{ purpose: 'invitation', language: 'ar', contentSid: 'HX1' }, { purpose: 'invitation', language: 'ar', contentSid: 'HX2' }];
    await putMappings({ ...base, mappings: dup }).expect(422);
    await putMappings({ ...base, mappings: [{ purpose: 'weekly_digest', language: 'ar', contentSid: 'HX1' }] }).expect(422);
    const other = (await h.admin<{ id: string }>(`insert into countries (code, name_ar, name_en, currency, phone_code, time_zone) values ('ZZ','z','Zed','ILS','+1','UTC') returning id`))[0]!.id;
    expect((await putMappings({ ...base, countryId: other, mappings: [] }).expect(404)).body.error).toBe('mapping_country_unknown');
  });

  it('sync: Twilio refusing is sync_failed, last_error is set, and senders, templates and mappings stay as they were', async () => {
    h.twilio.senders = [WA];
    h.twilio.templates = [tpl('HX1', 'approved')];
    await save('fail').expect(200);
    h.twilio.listError = new Error('Twilio answered 403 for https://content.twilio.com/v1/ContentAndApprovals');
    const res = await h.post('/api/messaging/settings/sync', admin).expect(503);
    expect(res.body.error).toBe('sync_failed');
    expect((await h.admin(`select state from twilio_senders`))).toEqual([{ state: 'available' }]);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.lastError).toContain('403');
    h.twilio.listError = null;
    await h.post('/api/messaging/settings/sync', admin).expect(200);
    expect((await h.get('/api/messaging/settings', admin).expect(200)).body.lastError).toBeNull();
  });

  it('pause and rollback are reachable over HTTP', async () => {
    await save('one').expect(200);
    expect((await h.put('/api/messaging/settings/paused', admin, { paused: false }).expect(200)).body).toMatchObject({ globalPaused: false, configVersion: 2 });
    const hist = (await h.get('/api/messaging/settings', admin)).body.history[0].id as string;
    const res = await h.post('/api/messaging/settings/rollback', admin, { historyId: hist, expectedConfigVersion: 2 }).expect(200);
    expect(res.body.configVersion).toBe(3);
    await h.put('/api/messaging/settings/paused', admin, { paused: 'yes' }).expect(422);
  });
});

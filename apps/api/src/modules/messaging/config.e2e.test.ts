import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import pg from 'pg';
import { Kysely, PostgresDialect } from 'kysely';
import { ConfigCache } from '@bms/messaging';
import { startHarness } from '../../../test/harness';
import type { RequestCtx } from '../../platform/tx';
import { ConfigService, type SaveCredentialsInput } from './config.service';
import { MessagingError } from './messaging.errors';

const SID = { accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32) };
const set = (tag: string, expectedConfigVersion: number): SaveCredentialsInput => ({
  ...SID, apiKeySecret: `api-secret-${tag}-0000`, authToken: `auth-token-${tag}-1111`, turnstileSiteKey: 'site-key', turnstileSecret: `turnstile-${tag}-2222`, expectedConfigVersion,
});

describe('messaging config service', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let svc: ConfigService;
  let ctx: RequestCtx;
  let admin2: RequestCtx;
  beforeAll(async () => {
    h = await startHarness();
    svc = h.app.get(ConfigService);
    const countryIds = ['GZ', 'EG', 'WB'].map((c) => h.country(c));
    const a1 = await h.newUser([[countryIds[0]!, 'system_admin']]);
    const a2 = await h.newUser([[countryIds[0]!, 'system_admin']]);
    ctx = { userId: a1.id, countryIds, requestId: 'req-1' };
    admin2 = { userId: a2.id, countryIds, requestId: 'req-2' };
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`delete from messaging_config_history`);
    await h.admin(`update messaging_config set account_sid = null, api_key_sid = null, turnstile_site_key = null,
      api_key_secret_version = null, auth_token_version = null, turnstile_secret_version = null,
      api_key_secret_mask = null, auth_token_mask = null, turnstile_secret_mask = null, config_version = 0, global_paused = true where id = 1`);
    h.twilio.accept();
    h.secretStore.reset();
  });
  afterEach(() => vi.restoreAllMocks());

  const auditCount = async (action: string): Promise<number> => (await h.admin(`select 1 from audit_log where action = $1`, [action])).length;
  const row = async () => (await h.admin<Record<string, unknown>>(`select * from messaging_config where id = 1`))[0]!;
  const fails = async (p: Promise<unknown>): Promise<MessagingError> => {
    const e = await p.then(() => undefined, (x: unknown) => x);
    expect(e).toBeInstanceOf(MessagingError);
    return e as MessagingError;
  };
  const body = (e: MessagingError) => e.getResponse() as { error: string; message: string; params: Record<string, unknown> };

  it('save activates the set: references and masks only in the database, history and audit written, the view shows masks', async () => {
    const savedBefore = await auditCount('messaging_credentials_saved');
    const view = await svc.saveCredentials(ctx, set('one', 0));
    expect(view).toMatchObject({ configVersion: 1, accountSid: SID.accountSid, apiKeySecretMask: '0000', authTokenMask: '1111', turnstileSecretMask: '2222', globalPaused: true });
    expect(view.history).toHaveLength(1);
    expect(await row()).toMatchObject({ config_version: '1', api_key_secret_version: 1, auth_token_version: 1, turnstile_secret_version: 1 });
    const audit = await h.admin<{ context: { outcome: string; fields: string[] } }>(`select context from audit_log where action = 'messaging_credentials_saved' order by id desc`);
    expect(audit).toHaveLength(savedBefore + 1);
    expect(audit[0]!.context.fields).toEqual(expect.arrayContaining(['accountSid', 'apiKeySecret', 'authToken']));
    expect(JSON.stringify(view)).not.toContain('api-secret-one');
  });

  it('a second save keeps secrets that were left out (their versions stay) and replaces the ones sent', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const view = await svc.saveCredentials(ctx, { ...SID, authToken: 'auth-token-two-9999', expectedConfigVersion: 1 });
    expect(view.configVersion).toBe(2);
    expect(await row()).toMatchObject({ api_key_secret_version: 1, auth_token_version: 2, turnstile_secret_version: 1, auth_token_mask: '9999', api_key_secret_mask: '0000' });
  });

  it('first save without the secrets is refused naming what is missing', async () => {
    const e = await fails(svc.saveCredentials(ctx, { ...SID, expectedConfigVersion: 0 }));
    expect(body(e)).toMatchObject({ error: 'credentials_incomplete', params: { fields: 'apiKeySecret, authToken' } });
  });

  it('running processes switch to the new set without a restart (ConfigCache hears the notification)', async () => {
    const pool = new pg.Pool({ connectionString: h.db.url, max: 2 });
    const cache = new ConfigCache(new Kysely({ dialect: new PostgresDialect({ pool }) }), h.secretStore, h.db.url, 600_000);
    await cache.start();
    try {
      expect(await cache.current()).toMatchObject({ configVersion: 0, apiKeySecret: null });
      await svc.saveCredentials(ctx, set('live', 0));
      const t0 = Date.now();
      while ((await cache.current()).configVersion !== 1 && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 25));
      expect(await cache.current()).toMatchObject({ configVersion: 1, apiKeySecret: 'api-secret-live-0000', authToken: 'auth-token-live-1111', turnstileSecret: 'turnstile-live-2222', accountSid: SID.accountSid });
    } finally {
      await cache.stop();
      await pool.end();
    }
  });

  it('save: invalid credentials write nothing to SSM and keep the active set', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const before = { ...(await row()) };
    const failedBefore = await auditCount('messaging_credentials_save_failed');
    const versionsBefore = h.secretStore.latestVersion('/bms/twilio/api-key-secret');
    h.twilio.refuse('content', 403);
    const e = await fails(svc.saveCredentials(ctx, set('two', 1)));
    expect(body(e)).toMatchObject({ error: 'credentials_invalid', params: { endpoints: 'content' } });
    expect(e.getStatus()).toBe(422);
    expect(h.secretStore.latestVersion('/bms/twilio/api-key-secret')).toBe(versionsBefore);
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(1);
    expect(await row()).toEqual(before);
    expect(await auditCount('messaging_credentials_save_failed')).toBe(failedBefore + 1);
  });

  it('save: an Auth Token Twilio refuses is its own refusal, even when the API key is fine', async () => {
    h.twilio.revoke('auth-token-bad-1111');
    const e = await fails(svc.saveCredentials(ctx, { ...set('bad', 0), authToken: 'auth-token-bad-1111' }));
    expect(body(e).error).toBe('auth_token_invalid');
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(0);
  });

  it('save: a failing webhook signature self-test refuses too', async () => {
    h.twilio.breakSignatureSelfTest = true;
    expect(body(await fails(svc.saveCredentials(ctx, set('x', 0)))).error).toBe('signature_self_test_failed');
  });

  it('save: Twilio unreachable refuses without writing', async () => {
    vi.spyOn(h.twilio, 'checkApiKey').mockRejectedValueOnce(new Error('ECONNRESET'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(body(await fails(svc.saveCredentials(ctx, set('x', 0)))).error).toBe('twilio_unreachable');
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(0);
  });

  it('save: SSM unavailable refuses with a clear code and changes nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.secretStore.unavailable = new Error('ssm down');
    const e = await fails(svc.saveCredentials(ctx, set('x', 0)));
    expect(body(e).error).toBe('secrets_store_unavailable');
    expect(e.getStatus()).toBe(503);
    expect((await row()).config_version).toBe('0');
  });

  it('save: SSM write ok then DB activation fails -> active references unchanged, page reports it', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const before = { ...(await row()) };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.admin(`create function app.t_fail_history() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$`);
    await h.admin(`create trigger t_fail before insert on messaging_config_history for each row execute function app.t_fail_history()`);
    try {
      const e = await fails(svc.saveCredentials(ctx, set('two', 1)));
      expect(body(e).error).toBe('activation_failed');
      expect(e.getStatus()).toBe(503);
    } finally {
      await h.admin(`drop trigger t_fail on messaging_config_history`);
      await h.admin(`drop function app.t_fail_history()`);
    }
    expect(h.secretStore.latestVersion('/bms/twilio/api-key-secret')).toBe(2); // the orphan exists in the store...
    expect(await row()).toEqual(before); // ...and nothing refers to it
  });

  it('two concurrent saves with the same expectedConfigVersion: one succeeds, the other gets 409 config_changed with who and when', async () => {
    const results = await Promise.allSettled([svc.saveCredentials(ctx, set('aaa', 0)), svc.saveCredentials(admin2, set('bbb', 0))]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    const err = bad[0]!.reason as MessagingError;
    expect(err).toBeInstanceOf(MessagingError);
    expect(err.getStatus()).toBe(409);
    const b = body(err);
    expect(b.error).toBe('config_changed');
    const winnerName = (await h.admin<{ name_en: string }>(`select u.name_en from messaging_config_history x join users u on u.id = x.activated_by`))[0]!.name_en;
    expect(b.params.byName).toBe(winnerName);
    expect(new Date(b.params.at as string).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await row()).config_version).toBe('1');
  });

  it('a stale expectedConfigVersion is refused before anything is written', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const e = await fails(svc.saveCredentials(admin2, set('two', 0)));
    expect(body(e).error).toBe('config_changed');
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(1);
  });

  it('rollback re-validates and re-activates an earlier set under a new config_version', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const second = await svc.saveCredentials(ctx, { ...set('two', 1) });
    const first = second.history.find((x) => x.configVersion === 1)!;
    const view = await svc.rollback(ctx, first.id, 2);
    expect(view.configVersion).toBe(3);
    expect(view.apiKeySecretMask).toBe('0000');
    expect(await row()).toMatchObject({ api_key_secret_version: 1, auth_token_version: 1, turnstile_secret_version: 1 });
    expect(view.history).toHaveLength(3);
  });

  it('rollback restores the whole set: SIDs and site key as well as the secrets', async () => {
    const A = { ...set('one', 0), accountSid: 'AC' + '1'.repeat(32), apiKeySid: 'SK' + '1'.repeat(32), turnstileSiteKey: 'site-A' };
    await svc.saveCredentials(ctx, A);
    const second = await svc.saveCredentials(ctx, { ...set('two', 1), accountSid: 'AC' + '2'.repeat(32), apiKeySid: 'SK' + '2'.repeat(32), turnstileSiteKey: 'site-B' });
    expect(second.apiKeySid).toBe('SK' + '2'.repeat(32));
    const first = second.history.find((x) => x.configVersion === 1)!;
    const view = await svc.rollback(ctx, first.id, 2);
    expect(view).toMatchObject({ accountSid: A.accountSid, apiKeySid: A.apiKeySid, turnstileSiteKey: 'site-A', apiKeySecretMask: '0000' });
    expect(await row()).toMatchObject({ account_sid: A.accountSid, api_key_sid: A.apiKeySid, turnstile_site_key: 'site-A' });
    const last = (await h.admin<Record<string, unknown>>(`select * from messaging_config_history order by id desc limit 1`))[0]!;
    expect(last).toMatchObject({ account_sid: A.accountSid, api_key_sid: A.apiKeySid, turnstile_site_key: 'site-A' });
  });

  it('rollback to a history row written without SIDs (before migration 0057) is refused with history_incomplete', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    await svc.saveCredentials(ctx, set('two', 1));
    const [old] = await h.admin<{ id: string }>(`update messaging_config_history set account_sid = null, api_key_sid = null, turnstile_site_key = null where config_version = 1 returning id`);
    const before = { ...(await row()) };
    const e = await fails(svc.rollback(ctx, old!.id, 2));
    expect(body(e).error).toBe('history_incomplete');
    expect(e.getStatus()).toBe(422);
    expect(await row()).toEqual(before);
  });

  it('rollback to a set Twilio now refuses is refused (rollback_invalid)', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    const second = await svc.saveCredentials(ctx, set('two', 1));
    const first = second.history.find((x) => x.configVersion === 1)!;
    h.twilio.revoke('api-secret-one-0000');
    const before = { ...(await row()) };
    const e = await fails(svc.rollback(ctx, first.id, 2));
    expect(body(e)).toMatchObject({ error: 'rollback_invalid' });
    expect(String(body(e).params.problems)).toContain('messages');
    expect(await row()).toEqual(before);
  });

  it('rollback to a history row older than 100 versions is refused (version_expired)', async () => {
    const first = await svc.saveCredentials(ctx, set('one', 0));
    const old = first.history[0]!;
    for (let i = 0; i < 100; i++) await h.secretStore.put('/bms/twilio/api-key-secret', `filler-${i}`);
    await svc.saveCredentials(ctx, set('two', 1));
    const e = await fails(svc.rollback(ctx, old.id, 2));
    expect(body(e)).toMatchObject({ error: 'version_expired' });
    expect(e.getStatus()).toBe(409);
    expect(typeof body(e).params.activatedAt).toBe('string');
  });

  it('rollback to an unknown or malformed history id is 404 history_not_found', async () => {
    await svc.saveCredentials(ctx, set('one', 0));
    for (const id of ['999999', 'abc', '1; drop table x']) expect(body(await fails(svc.rollback(ctx, id, 1))).error).toBe('history_not_found');
  });

  it('pause: flips, bumps config_version and audits; a new install starts paused', async () => {
    expect((await svc.view(ctx)).globalPaused).toBe(true);
    const pausedBefore = await auditCount('messaging_paused_changed');
    const view = await svc.setGlobalPaused(ctx, false);
    expect(view).toMatchObject({ globalPaused: false, configVersion: 1 });
    expect(await auditCount('messaging_paused_changed')).toBe(pausedBefore + 1);
  });

  it('every method needs messaging_settings: a Country Manager is refused (403 naming the permission), a System Admin passes', async () => {
    const gz = h.country('GZ');
    const cm = await h.newUser([[gz, 'country_manager']]);
    const cmCtx: RequestCtx = { userId: cm.id, countryIds: [gz], requestId: 'cm' };
    const calls = [
      () => svc.view(cmCtx), () => svc.setGlobalPaused(cmCtx, false), () => svc.saveCredentials(cmCtx, set('x', 0)), () => svc.rollback(cmCtx, '1', 0),
    ];
    for (const call of calls) {
      const e = await call().then(() => undefined, (x: unknown) => x);
      expect(e).toBeInstanceOf(ForbiddenException);
      expect((e as ForbiddenException).getResponse()).toMatchObject({ error: 'permission_denied', missingPermission: 'messaging_settings' });
    }
    expect((await row()).config_version).toBe('0');
    expect(h.secretStore.latestVersion('/bms/twilio/auth-token')).toBe(0);
  });

  it('planted secret: after save, rollback and an error, the planted value appears in no API response, log line, audit row, or error body', async () => {
    const planted = ['PLANT-api-Zq81xKd9', 'PLANT-auth-Rt55mWe3', 'PLANT-turn-Hv20pLc7'];
    const out: string[] = [];
    const sink = (...a: unknown[]): void => { out.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
    for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation(sink);
    vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => { sink(String(c)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => { sink(String(c)); return true; });
    const responses: unknown[] = [];

    responses.push(await svc.saveCredentials(ctx, { ...SID, apiKeySecret: planted[0], authToken: planted[1], turnstileSecret: planted[2], expectedConfigVersion: 0 }));
    responses.push(await svc.saveCredentials(ctx, { ...SID, apiKeySecret: 'PLANT-api-second-0000', expectedConfigVersion: 1 }));
    responses.push(await svc.rollback(ctx, (responses[0] as { history: Array<{ id: string }> }).history[0]!.id, 2));
    responses.push(await svc.view(ctx));

    // Errors that echo the secrets, from the store and from Twilio.
    h.secretStore.unavailable = new Error(`SSM said no to ${planted[1]} and ${JSON.stringify(planted[0])}`);
    responses.push((await fails(svc.saveCredentials(ctx, { ...SID, turnstileSecret: planted[2], expectedConfigVersion: 3 }))).getResponse());
    responses.push((await fails(svc.rollback(ctx, '1', 3))).getResponse());
    h.secretStore.unavailable = null;
    vi.spyOn(h.twilio, 'checkApiKey').mockRejectedValueOnce(new Error(`connect failed with ${Buffer.from(`${SID.apiKeySid}:${planted[0]}`).toString('base64')} ${planted[0]}`));
    responses.push((await fails(svc.saveCredentials(ctx, { ...SID, apiKeySecret: planted[0], expectedConfigVersion: 3 }))).getResponse());
    vi.spyOn(h.twilio, 'checkAuthToken').mockRejectedValueOnce(new Error(`bad ${planted[1]}`));
    responses.push((await fails(svc.saveCredentials(ctx, { ...SID, apiKeySecret: planted[0], expectedConfigVersion: 3 }))).getResponse());
    // A failed activation (DB side) too.
    await h.admin(`create function app.t_fail_history() returns trigger language plpgsql as $$ begin raise exception 'forced %', 'x'; end $$`);
    await h.admin(`create trigger t_fail before insert on messaging_config_history for each row execute function app.t_fail_history()`);
    try {
      responses.push((await fails(svc.saveCredentials(ctx, { ...SID, apiKeySecret: planted[0], expectedConfigVersion: 3 }))).getResponse());
    } finally {
      await h.admin(`drop trigger t_fail on messaging_config_history`);
      await h.admin(`drop function app.t_fail_history()`);
    }

    const audit = JSON.stringify(await h.admin(`select * from audit_log`));
    const dbRows = JSON.stringify([await row(), await h.admin(`select * from messaging_config_history`)]);
    const everything = [JSON.stringify(responses), out.join('\n'), audit, dbRows];
    for (const p of planted) for (const where of everything) {
      expect(where).not.toContain(p);
      expect(where).not.toContain(encodeURIComponent(p));
      expect(where).not.toContain(Buffer.from(p).toString('base64'));
    }
    expect(out.length).toBeGreaterThan(0); // the failures did log; the values are scrubbed
  });
});

import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { ENDPOINT_HINTS, isTwilioUnreachableStatus, type PermissionReport, SecretVersionNotFound, type SecretName, type SecretStore, type TwilioCreds, type TwilioPort } from '@bms/messaging';
import { DB_TOKEN, type DB } from '../../platform/db';
import { logWarn, redactForLog, registerLogSecrets } from '../../platform/log';
import { withTx, type RequestCtx } from '../../platform/tx';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

export const SECRET_STORE = Symbol('BMS_MESSAGING_SECRET_STORE');
export const TWILIO_PORT = Symbol('BMS_TWILIO_PORT');

export interface SaveCredentialsInput {
  /** Left out with apiKeySid, apiKeySecret and authToken: a Turnstile-only save (the Twilio set is kept, not checked). */
  accountSid?: string;
  apiKeySid?: string;
  /** Secrets are write-only: left out (or empty) means "keep the active one". */
  apiKeySecret?: string;
  authToken?: string;
  turnstileSiteKey?: string;
  turnstileSecret?: string;
  expectedConfigVersion: number;
}

export interface ConfigHistoryItem {
  id: string;
  configVersion: number;
  apiKeySecretMask: string | null;
  authTokenMask: string | null;
  turnstileSecretMask: string | null;
  activatedAt: Date;
  activatedByName: string | null;
}

export interface ConnectionTest {
  ok: boolean;
  apiKey: Array<PermissionReport[number] & { hint?: string }>;
  authToken: { ok: boolean; status: number };
  signatureOk: boolean;
}

/** What the page may see: never a secret, only masks (the last 4 characters of a secret of 8 or more). */
export interface ConfigView {
  configVersion: number;
  accountSid: string | null;
  apiKeySid: string | null;
  apiKeySecretMask: string | null;
  authTokenMask: string | null;
  turnstileSiteKey: string | null;
  turnstileSecretMask: string | null;
  globalPaused: boolean;
  lastValidatedAt: Date | null;
  lastSyncedAt: Date | null;
  lastError: string | null;
  history: ConfigHistoryItem[];
}

interface Row {
  config_version: string;
  account_sid: string | null; api_key_sid: string | null; turnstile_site_key: string | null;
  api_key_secret_version: number | null; auth_token_version: number | null; turnstile_secret_version: number | null;
  api_key_secret_mask: string | null; auth_token_mask: string | null; turnstile_secret_mask: string | null;
  global_paused: boolean; last_validated_at: Date | null; last_synced_at: Date | null; last_error: string | null;
}
interface HistoryRow {
  id: string; config_version: string;
  api_key_secret_version: number | null; auth_token_version: number | null; turnstile_secret_version: number | null;
  api_key_secret_mask: string | null; auth_token_mask: string | null; turnstile_secret_mask: string | null;
  account_sid: string | null; api_key_sid: string | null; turnstile_site_key: string | null;
  activated_at: Date; name_en: string | null;
}

interface Versions { apiKeySecret: number | null; authToken: number | null; turnstileSecret: number | null }
interface Masks { apiKeySecret: string | null; authToken: string | null; turnstileSecret: string | null }
interface Activation {
  kind: 'messaging_credentials_saved' | 'messaging_credentials_rolled_back';
  expected: number;
  accountSid: string | null; apiKeySid: string | null; turnstileSiteKey: string | null;
  versions: Versions; masks: Masks;
  /** Names of what changed, for the audit row (never values). */
  fields: string[];
}
interface Candidate { accountSid: string; apiKeySid: string; apiKeySecret: string; authToken: string }

const SECRET_NAMES = { apiKeySecret: '/bms/twilio/api-key-secret', authToken: '/bms/twilio/auth-token', turnstileSecret: '/bms/turnstile/secret' } as const satisfies Record<string, SecretName>;
const maskOf = (v: string): string | null => (v.length >= 8 ? v.slice(-4) : null);
const none = (v: string | undefined): string | undefined => (v === undefined || v === '' ? undefined : v);

/**
 * Twilio and Turnstile credentials (design 5.1). Secrets go to the secret store as new versions; the database holds only
 * the version numbers and masks. A set becomes active in one transaction guarded by config_version, then every process
 * is told (pg_notify). Nothing here returns, logs or audits a secret value.
 */
@Injectable()
export class ConfigService {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(SECRET_STORE) private readonly store: SecretStore,
    @Inject(TWILIO_PORT) private readonly twilio: TwilioPort,
  ) {}

  private requireSettings(actor: RequestCtx): Promise<void> {
    return requireMessagingSettings(this.db, actor);
  }

  async view(actor: RequestCtx): Promise<ConfigView> {
    await this.requireSettings(actor);
    return withTx(actor, (tx) => this.readView(tx));
  }

  /** The active API key set, for the calls the API makes itself (sync, connection test). Null until credentials were saved. */
  async activeApiCredentials(actor: RequestCtx): Promise<(TwilioCreds & { authToken: string }) | null> {
    const cur = await withTx(actor, (tx) => this.readRow(tx));
    if (!cur.account_sid || !cur.api_key_sid || cur.api_key_secret_version === null || cur.auth_token_version === null) return null;
    const [apiKeySecret, authToken] = [
      await this.storeCall(() => this.store.get(SECRET_NAMES.apiKeySecret, cur.api_key_secret_version!)),
      await this.storeCall(() => this.store.get(SECRET_NAMES.authToken, cur.auth_token_version!)),
    ];
    registerLogSecrets([apiKeySecret, authToken]);
    return { accountSid: cur.account_sid, apiKeySid: cur.api_key_sid, apiKeySecret, authToken };
  }

  /** Checks the active set against Twilio without changing anything: per endpoint what the API key may do, the Auth Token, and the signature self test. */
  async testConnection(actor: RequestCtx): Promise<ConnectionTest> {
    await this.requireSettings(actor);
    const c = await this.activeApiCredentials(actor);
    if (!c) throw new MessagingError('credentials_incomplete', 'No credentials are saved yet.', { fields: 'accountSid, apiKeySid, apiKeySecret, authToken' });
    let report: PermissionReport;
    let token: { ok: boolean; status: number };
    try {
      report = await this.twilio.checkApiKey(c);
      token = await this.twilio.checkAuthToken(c);
    } catch (e) {
      this.logFailure('twilio_check', e);
      throw new MessagingError('twilio_unreachable', 'Twilio could not be reached to check the credentials.');
    }
    if (report.some((r) => isTwilioUnreachableStatus(r.status)) || isTwilioUnreachableStatus(token.status)) {
      throw new MessagingError('twilio_unreachable', 'Twilio could not be reached to check the credentials.');
    }
    const signatureOk = this.twilio.signatureSelfTest(c.authToken);
    return {
      ok: report.every((r) => r.ok) && token.ok && signatureOk,
      apiKey: report.map((r) => ({ ...r, ...(r.ok ? {} : { hint: ENDPOINT_HINTS[r.endpoint] }) })),
      authToken: token,
      signatureOk,
    };
  }

  async setGlobalPaused(actor: RequestCtx, paused: boolean): Promise<ConfigView> {
    await this.requireSettings(actor);
    return withTx(actor, async (tx) => {
      const r = await sql<{ config_version: string }>`update messaging_config set global_paused = ${paused},
        config_version = config_version + 1, updated_at = now() where id = 1 returning config_version`.execute(tx);
      await sql`select app.audit_business('messaging_paused_changed', null, ${JSON.stringify({ paused })}::jsonb)`.execute(tx);
      await sql`select pg_notify('messaging_config', ${r.rows[0]!.config_version})`.execute(tx);
      return this.readView(tx);
    });
  }

  async saveCredentials(actor: RequestCtx, input: SaveCredentialsInput): Promise<ConfigView> {
    await this.requireSettings(actor);
    const newSecrets = { apiKeySecret: none(input.apiKeySecret), authToken: none(input.authToken), turnstileSecret: none(input.turnstileSecret) };
    registerLogSecrets(Object.values(newSecrets)); // before anything can fail and log
    try {
      return await this.save(actor, input, newSecrets);
    } catch (e) {
      await this.auditFailure(actor, 'messaging_credentials_save_failed', e);
      throw e;
    }
  }

  private async save(actor: RequestCtx, input: SaveCredentialsInput, news: { apiKeySecret?: string; authToken?: string; turnstileSecret?: string }): Promise<ConfigView> {
    const cur = await withTx(actor, (tx) => this.readRow(tx));
    if (Number(cur.config_version) !== input.expectedConfigVersion) throw await withTx(actor, (tx) => this.conflict(tx));

    const twilioTouched = news.apiKeySecret !== undefined || news.authToken !== undefined
      || (input.accountSid ?? null) !== cur.account_sid || (input.apiKeySid ?? null) !== cur.api_key_sid;
    if (!twilioTouched && (input.accountSid === undefined || input.apiKeySid === undefined)) return this.saveTurnstileOnly(actor, input, news.turnstileSecret, cur);
    if (!input.accountSid || !input.apiKeySid) {
      const gaps = [...(input.accountSid ? [] : ['accountSid']), ...(input.apiKeySid ? [] : ['apiKeySid'])];
      throw new MessagingError('credentials_incomplete', `These are missing: ${gaps.join(', ')}.`, { fields: gaps.join(', ') });
    }
    const accountSid = input.accountSid, apiKeySid = input.apiKeySid;

    // The complete set to check: what is new, and for the rest what is active now.
    const keep = async (name: SecretName, version: number | null): Promise<string | undefined> =>
      version === null ? undefined : this.storeCall(() => this.store.get(name, version));
    const apiKeySecret = news.apiKeySecret ?? await keep(SECRET_NAMES.apiKeySecret, cur.api_key_secret_version);
    const authToken = news.authToken ?? await keep(SECRET_NAMES.authToken, cur.auth_token_version);
    registerLogSecrets([apiKeySecret, authToken]);
    const missing = [...(apiKeySecret ? [] : ['apiKeySecret']), ...(authToken ? [] : ['authToken'])];
    if (!apiKeySecret || !authToken) {
      throw new MessagingError('credentials_incomplete', `These are missing: ${missing.join(', ')}.`, { fields: missing.join(', ') });
    }
    const candidate: Candidate = { accountSid, apiKeySid, apiKeySecret, authToken };

    // 1. Validate before writing anything: a refusal leaves the store and the active set untouched.
    await this.validate(candidate, 'save');

    // 2. New versions. Nothing refers to them yet, so a crash from here to activation leaves harmless orphans.
    const versions: Versions = { apiKeySecret: cur.api_key_secret_version, authToken: cur.auth_token_version, turnstileSecret: cur.turnstile_secret_version };
    const masks: Masks = { apiKeySecret: cur.api_key_secret_mask, authToken: cur.auth_token_mask, turnstileSecret: cur.turnstile_secret_mask };
    const written: Candidate = { ...candidate };
    for (const key of ['apiKeySecret', 'authToken', 'turnstileSecret'] as const) {
      const value = news[key];
      if (value === undefined) continue;
      versions[key] = await this.storeCall(() => this.store.put(SECRET_NAMES[key], value));
      masks[key] = maskOf(value);
    }

    // 3. Read the complete new set back by version and check it again.
    for (const key of ['apiKeySecret', 'authToken', 'turnstileSecret'] as const) {
      if (news[key] === undefined) continue;
      const back = await this.storeCall(() => this.store.get(SECRET_NAMES[key], versions[key]!));
      if (back !== news[key]) throw new MessagingError('secrets_store_unavailable', 'The secret store did not return what was written.');
      if (key !== 'turnstileSecret') written[key] = back;
    }
    await this.validate(written, 'save');

    // 4. Activate atomically.
    const fields = [
      ...(accountSid !== cur.account_sid ? ['accountSid'] : []),
      ...(apiKeySid !== cur.api_key_sid ? ['apiKeySid'] : []),
      ...(input.turnstileSiteKey !== undefined && input.turnstileSiteKey !== cur.turnstile_site_key ? ['turnstileSiteKey'] : []),
      ...(['apiKeySecret', 'authToken', 'turnstileSecret'] as const).filter((k) => news[k] !== undefined),
    ];
    return this.activate(actor, {
      kind: 'messaging_credentials_saved',
      expected: input.expectedConfigVersion,
      accountSid,
      apiKeySid,
      turnstileSiteKey: input.turnstileSiteKey ?? cur.turnstile_site_key,
      versions, masks, fields,
    });
  }

  /**
   * The public pages need Turnstile whether or not messaging is set up: with no Twilio field given, only the Turnstile
   * keys change and the Twilio set (possibly none) is kept as it is, without asking Twilio.
   */
  private async saveTurnstileOnly(actor: RequestCtx, input: SaveCredentialsInput, secret: string | undefined, cur: Row): Promise<ConfigView> {
    const siteKey = input.turnstileSiteKey || undefined;
    const fields = [...(siteKey !== undefined && siteKey !== cur.turnstile_site_key ? ['turnstileSiteKey'] : []), ...(secret !== undefined ? ['turnstileSecret'] : [])];
    if (fields.length === 0) {
      const all = 'accountSid, apiKeySid, apiKeySecret, authToken';
      throw new MessagingError('credentials_incomplete', `These are missing: ${all}.`, { fields: all });
    }
    const versions: Versions = { apiKeySecret: cur.api_key_secret_version, authToken: cur.auth_token_version, turnstileSecret: cur.turnstile_secret_version };
    const masks: Masks = { apiKeySecret: cur.api_key_secret_mask, authToken: cur.auth_token_mask, turnstileSecret: cur.turnstile_secret_mask };
    if (secret !== undefined) {
      versions.turnstileSecret = await this.storeCall(() => this.store.put(SECRET_NAMES.turnstileSecret, secret));
      const back = await this.storeCall(() => this.store.get(SECRET_NAMES.turnstileSecret, versions.turnstileSecret!));
      if (back !== secret) throw new MessagingError('secrets_store_unavailable', 'The secret store did not return what was written.');
      masks.turnstileSecret = maskOf(secret);
    }
    return this.activate(actor, {
      kind: 'messaging_credentials_saved',
      expected: input.expectedConfigVersion,
      accountSid: cur.account_sid, apiKeySid: cur.api_key_sid,
      turnstileSiteKey: siteKey ?? cur.turnstile_site_key,
      versions, masks, fields,
    });
  }

  async rollback(actor: RequestCtx, historyId: string, expectedConfigVersion: number): Promise<ConfigView> {
    await this.requireSettings(actor);
    try {
      return await this.rollbackTo(actor, historyId, expectedConfigVersion);
    } catch (e) {
      await this.auditFailure(actor, 'messaging_credentials_rollback_failed', e);
      throw e;
    }
  }

  private async rollbackTo(actor: RequestCtx, historyId: string, expected: number): Promise<ConfigView> {
    const found = /^\d{1,18}$/.test(historyId)
      ? await withTx(actor, async (tx) => ({
          cur: await this.readRow(tx),
          h: (await sql<HistoryRow>`select h.id, h.config_version, h.api_key_secret_version, h.auth_token_version, h.turnstile_secret_version,
              h.api_key_secret_mask, h.auth_token_mask, h.turnstile_secret_mask, h.account_sid, h.api_key_sid, h.turnstile_site_key, h.activated_at, null::text as name_en
            from messaging_config_history h where h.id = ${historyId}::bigint`.execute(tx)).rows[0],
        }))
      : undefined;
    if (!found?.h) throw new MessagingError('history_not_found', 'That earlier set of credentials was not found.');
    const { cur, h } = found;
    if (Number(cur.config_version) !== expected) throw await withTx(actor, (tx) => this.conflict(tx));
    // Rows written before migration 0057 hold no SIDs: restoring only the secrets would pair them with the wrong account.
    if (!h.account_sid || !h.api_key_sid) throw new MessagingError('history_incomplete', 'This earlier set was saved before account details were recorded with it.');

    // Older than SSM's 100 versions: the secret is gone, not merely refused.
    const expired = (): MessagingError => new MessagingError('version_expired', 'That earlier set is older than the secret store keeps.', { activatedAt: h.activated_at.toISOString() });
    const read = (name: SecretName, v: number | null): Promise<string | null> => (v === null ? Promise.resolve(null) : this.storeCall(() => this.store.get(name, v), expired));
    const [apiKeySecret, authToken] = [await read(SECRET_NAMES.apiKeySecret, h.api_key_secret_version), await read(SECRET_NAMES.authToken, h.auth_token_version)];
    await read(SECRET_NAMES.turnstileSecret, h.turnstile_secret_version);
    registerLogSecrets([apiKeySecret, authToken]);
    if (!apiKeySecret || !authToken) {
      throw new MessagingError('rollback_invalid', 'This set has no API key secret or Auth Token.', { problems: 'incomplete' });
    }
    await this.validate({ accountSid: h.account_sid, apiKeySid: h.api_key_sid, apiKeySecret, authToken }, 'rollback');

    return this.activate(actor, {
      kind: 'messaging_credentials_rolled_back',
      expected,
      accountSid: h.account_sid, apiKeySid: h.api_key_sid, turnstileSiteKey: h.turnstile_site_key,
      versions: { apiKeySecret: h.api_key_secret_version, authToken: h.auth_token_version, turnstileSecret: h.turnstile_secret_version },
      masks: { apiKeySecret: h.api_key_secret_mask, authToken: h.auth_token_mask, turnstileSecret: h.turnstile_secret_mask },
      fields: [`restoredFromConfigVersion:${h.config_version}`],
    });
  }

  /** Twilio must accept the whole set: every endpoint 4b uses for the API key, the Auth Token, and the signature check. */
  private async validate(c: Candidate, mode: 'save' | 'rollback'): Promise<void> {
    let report: Awaited<ReturnType<TwilioPort['checkApiKey']>>;
    let token: Awaited<ReturnType<TwilioPort['checkAuthToken']>>;
    try {
      report = await this.twilio.checkApiKey({ accountSid: c.accountSid, apiKeySid: c.apiKeySid, apiKeySecret: c.apiKeySecret });
      token = await this.twilio.checkAuthToken({ accountSid: c.accountSid, authToken: c.authToken });
    } catch (e) {
      this.logFailure('twilio_check', e);
      throw new MessagingError('twilio_unreachable', 'Twilio could not be reached to check the credentials.');
    }
    // 408/429/5xx say Twilio did not judge the credential (timeout, rate limit, outage): never "invalid".
    if (report.some((r) => isTwilioUnreachableStatus(r.status)) || isTwilioUnreachableStatus(token.status)) {
      throw new MessagingError('twilio_unreachable', 'Twilio could not be reached to check the credentials.');
    }
    const refused = report.filter((r) => !r.ok).map((r) => r.endpoint);
    const problems = [...refused, ...(token.ok ? [] : ['auth_token']), ...(this.twilio.signatureSelfTest(c.authToken) ? [] : ['webhook_signature'])];
    if (problems.length === 0) return;
    if (mode === 'rollback') throw new MessagingError('rollback_invalid', `Twilio no longer accepts this set: ${problems.join(', ')}.`, { problems: problems.join(', ') });
    if (refused.length > 0) throw new MessagingError('credentials_invalid', `Twilio refused the API key for: ${refused.join(', ')}.`, { endpoints: refused.join(', ') });
    if (!token.ok) throw new MessagingError('auth_token_invalid', 'Twilio did not accept the Auth Token.');
    throw new MessagingError('signature_self_test_failed', 'The webhook signature check failed with this Auth Token.');
  }

  /** One transaction: references and masks, config_version guarded by the expected value, history, audit, notification. */
  private async activate(actor: RequestCtx, a: Activation): Promise<ConfigView> {
    try {
      return await withTx(actor, async (tx) => {
        const r = await sql<{ config_version: string }>`update messaging_config set
            account_sid = ${a.accountSid}, api_key_sid = ${a.apiKeySid}, turnstile_site_key = ${a.turnstileSiteKey},
            api_key_secret_version = ${a.versions.apiKeySecret}, auth_token_version = ${a.versions.authToken}, turnstile_secret_version = ${a.versions.turnstileSecret},
            api_key_secret_mask = ${a.masks.apiKeySecret}, auth_token_mask = ${a.masks.authToken}, turnstile_secret_mask = ${a.masks.turnstileSecret},
            config_version = config_version + 1, last_validated_at = now(), last_error = null, updated_at = now()
          where id = 1 and config_version = ${a.expected} returning config_version`.execute(tx);
        const row = r.rows[0];
        if (!row) throw await this.conflict(tx); // someone activated first (the update waited for their commit)
        await sql`insert into messaging_config_history (config_version, api_key_secret_version, auth_token_version, turnstile_secret_version,
            api_key_secret_mask, auth_token_mask, turnstile_secret_mask, account_sid, api_key_sid, turnstile_site_key)
          values (${row.config_version}, ${a.versions.apiKeySecret}, ${a.versions.authToken}, ${a.versions.turnstileSecret},
            ${a.masks.apiKeySecret}, ${a.masks.authToken}, ${a.masks.turnstileSecret}, ${a.accountSid}, ${a.apiKeySid}, ${a.turnstileSiteKey})`.execute(tx);
        await sql`select app.audit_business(${a.kind}, null, ${JSON.stringify({ outcome: 'activated', configVersion: Number(row.config_version), fields: a.fields })}::jsonb)`.execute(tx);
        await sql`select pg_notify('messaging_config', ${row.config_version})`.execute(tx);
        return this.readView(tx);
      });
    } catch (e) {
      if (e instanceof MessagingError) throw e;
      this.logFailure('activation', e);
      throw new MessagingError('activation_failed', 'The new secrets were stored but could not be activated; the active set is unchanged.');
    }
  }

  /** 409 config_changed, naming who activated the current version and when (the person is only known for credential saves). */
  private async conflict(tx: Kysely<DB>): Promise<MessagingError> {
    const r = (await sql<{ at: Date; by_name: string | null }>`select coalesce(h.activated_at, c.updated_at) as at, u.name_en as by_name
      from messaging_config c
      left join lateral (select x.activated_at, x.activated_by, x.config_version from messaging_config_history x order by x.id desc limit 1) h
        on h.config_version = c.config_version
      left join users u on u.id = h.activated_by
      where c.id = 1`.execute(tx)).rows[0]!;
    return new MessagingError('config_changed', 'Another admin changed the messaging settings after this page was opened.', {
      at: r.at.toISOString(), byName: r.by_name, // null when unknown: the web says "Another admin" in the user's language
    });
  }

  private async readRow(tx: Kysely<DB>): Promise<Row> {
    return (await sql<Row>`select config_version, account_sid, api_key_sid, turnstile_site_key, api_key_secret_version, auth_token_version,
        turnstile_secret_version, api_key_secret_mask, auth_token_mask, turnstile_secret_mask, global_paused, last_validated_at, last_synced_at, last_error
      from messaging_config where id = 1`.execute(tx)).rows[0]!;
  }

  private async readView(tx: Kysely<DB>): Promise<ConfigView> {
    const r = await this.readRow(tx);
    const history = (await sql<HistoryRow>`select h.id, h.config_version, h.api_key_secret_version, h.auth_token_version, h.turnstile_secret_version,
        h.api_key_secret_mask, h.auth_token_mask, h.turnstile_secret_mask, h.activated_at, u.name_en
      from messaging_config_history h left join users u on u.id = h.activated_by order by h.id desc limit 100`.execute(tx)).rows;
    return {
      configVersion: Number(r.config_version),
      accountSid: r.account_sid, apiKeySid: r.api_key_sid,
      apiKeySecretMask: r.api_key_secret_mask, authTokenMask: r.auth_token_mask, turnstileSiteKey: r.turnstile_site_key, turnstileSecretMask: r.turnstile_secret_mask,
      globalPaused: r.global_paused, lastValidatedAt: r.last_validated_at, lastSyncedAt: r.last_synced_at, lastError: r.last_error,
      history: history.map((h) => ({
        id: h.id, configVersion: Number(h.config_version),
        apiKeySecretMask: h.api_key_secret_mask, authTokenMask: h.auth_token_mask, turnstileSecretMask: h.turnstile_secret_mask,
        activatedAt: h.activated_at, activatedByName: h.name_en,
      })),
    };
  }

  /** Secret-store failures become one refusal; the error text (which could echo a name or value) goes only to the scrubbed log. */
  private async storeCall<T>(fn: () => Promise<T>, expired?: () => MessagingError): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof SecretVersionNotFound && expired) throw expired();
      this.logFailure('secret_store', e);
      throw new MessagingError('secrets_store_unavailable', 'The secret store is not reachable.');
    }
  }

  private logFailure(stage: string, e: unknown): void {
    const detail = redactForLog(e instanceof Error ? e.message : String(e)).slice(0, 200);
    logWarn('messaging_config_failed', { stage, kind: e instanceof Error ? e.name : 'unknown', detail });
  }

  /** A refused save or rollback is audited on its own (the failed transaction took its own rows with it): who, what, outcome, never values. */
  private async auditFailure(actor: RequestCtx, kind: string, e: unknown): Promise<void> {
    const outcome = e instanceof MessagingError ? e.code : 'unexpected';
    try {
      await withTx(actor, (tx) => sql`select app.audit_business(${kind}, null, ${JSON.stringify({ outcome })}::jsonb)`.execute(tx).then(() => undefined));
    } catch {
      // Inside an aborted request transaction the audit cannot be written; the refusal itself still reaches the caller.
    }
  }
}

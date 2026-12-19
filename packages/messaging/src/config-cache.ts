import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import type { SecretName, SecretStore } from './secret-store';

/** What the messaging code runs with. Secrets are in memory only: never log, serialize or return this object. */
export interface ActiveConfig {
  configVersion: number;
  accountSid: string | null;
  apiKeySid: string | null;
  apiKeySecret: string | null;
  authToken: string | null;
  turnstileSiteKey: string | null;
  turnstileSecret: string | null;
  globalPaused: boolean;
}

// Any Kysely schema: the package reads one table and needs no generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

interface Row {
  config_version: string | number;
  account_sid: string | null;
  api_key_sid: string | null;
  turnstile_site_key: string | null;
  api_key_secret_version: number | null;
  auth_token_version: number | null;
  turnstile_secret_version: number | null;
  global_paused: boolean;
}

export const CONFIG_CHANNEL = 'messaging_config';
const RECONNECT_MS = 1000;

const warn = (event: string, fields: Record<string, string | number> = {}): void => {
  console.warn(JSON.stringify({ level: 'warn', event, ...fields }));
};

/**
 * The active Twilio/Turnstile set, cached by config_version. It reloads when the API activates a new set
 * (LISTEN messaging_config on its own connection, not the pool) and, as a fallback for a missed notification or a dropped
 * connection, every `pollMs` by comparing config_version. Secrets are read from the store by the explicit versions the
 * row names. A failed reload (store down, version gone) keeps the set in use and is retried at the next notification or poll.
 */
export class ConfigCache {
  private active?: ActiveConfig;
  private running?: Promise<void>;
  private again = false;
  private listener?: pg.Client;
  private timer?: NodeJS.Timeout;
  private reconnect?: NodeJS.Timeout;
  private stopped = true;

  constructor(
    private readonly db: AnyDb,
    private readonly store: SecretStore,
    private readonly listenUrl: string,
    private readonly pollMs = 300_000,
  ) {}

  /** The set in force. The first call loads it (and throws if that fails); later calls never wait for a reload. */
  async current(): Promise<ActiveConfig> {
    if (!this.active) await this.reload();
    return this.active!;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.reload();
    this.timer = setInterval(() => void this.reloadQuietly('poll'), this.pollMs);
    this.timer.unref();
    await this.listen();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.reconnect);
    const l = this.listener;
    this.listener = undefined;
    l?.removeAllListeners();
    l?.on('error', () => undefined);
    await l?.end().catch(() => undefined);
    await this.running?.catch(() => undefined);
  }

  /** Loads the row; when its version differs from the cached one, reads the secrets and swaps the set in one step. */
  reload(): Promise<void> {
    if (this.running) {
      this.again = true; // a notification arrived mid-load: look once more when this one ends
      return this.running;
    }
    const run = (async () => {
      do {
        this.again = false;
        await this.load();
      } while (this.again);
    })().finally(() => { this.running = undefined; });
    this.running = run;
    return run;
  }

  private async load(): Promise<void> {
    const r = (await sql<Row>`select config_version, account_sid, api_key_sid, turnstile_site_key,
        api_key_secret_version, auth_token_version, turnstile_secret_version, global_paused
      from messaging_config where id = 1`.execute(this.db)).rows[0];
    if (!r) throw new Error('messaging_config row is missing');
    const version = Number(r.config_version);
    if (this.active && this.active.configVersion === version) return;
    const read = (name: SecretName, v: number | null): Promise<string | null> => (v === null ? Promise.resolve(null) : this.store.get(name, v));
    const [apiKeySecret, authToken, turnstileSecret] = await Promise.all([
      read('/bms/twilio/api-key-secret', r.api_key_secret_version),
      read('/bms/twilio/auth-token', r.auth_token_version),
      read('/bms/turnstile/secret', r.turnstile_secret_version),
    ]);
    this.active = {
      configVersion: version,
      accountSid: r.account_sid,
      apiKeySid: r.api_key_sid,
      apiKeySecret,
      authToken,
      turnstileSiteKey: r.turnstile_site_key,
      turnstileSecret,
      globalPaused: r.global_paused,
    };
  }

  private async reloadQuietly(why: string): Promise<void> {
    try {
      await this.reload();
    } catch (e) {
      // Never put the error text in the log: a store error can echo a parameter name or value.
      warn('messaging_config_reload_failed', { why, kind: (e as Error).name });
    }
  }

  private async listen(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: this.listenUrl });
    const lost = (): void => {
      if (this.listener !== client) return;
      this.listener = undefined;
      client.removeAllListeners();
      client.on('error', () => undefined);
      void client.end().catch(() => undefined);
      if (!this.stopped) this.reconnect = setTimeout(() => void this.listen(), RECONNECT_MS);
    };
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (m) => { if (m.channel === CONFIG_CHANNEL) void this.reloadQuietly('notify'); });
    try {
      await client.connect();
      this.listener = client;
      await client.query(`listen ${CONFIG_CHANNEL}`);
      void this.reloadQuietly('reconnect'); // anything activated while we were not listening
    } catch {
      this.listener = client;
      lost();
    }
  }
}

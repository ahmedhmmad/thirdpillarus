import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTxOn } from '../../platform/tx';
import { ABSOLUTE_LIFETIME_MS, AUTH_OPTIONS, CLOCK, IDLE_TIMEOUT_MS, RECHECK_MS, type AuthOptions, type Clock } from './auth.config';

export type ExchangeResult =
  | { kind: 'ok'; userId: string }
  | { kind: 'invalid_token' }
  /** The token belongs to the other app's Cognito client than the `client` field says. */
  | { kind: 'wrong_client'; expected: 'web' | 'field' }
  | { kind: 'forbidden' };

export type QueueExchangeResult =
  | { kind: 'ok'; userId: string; token: string }
  /** The phone is the caller's own, but an administrator revoked it or ordered it wiped. */
  | { kind: 'revoked' | 'wipe' }
  | { kind: 'denied' };

export interface AuthedSession {
  sessionId: string;
  userId: string;
  countryIds: string[];
  /** The session was opened by a phone that is now revoked or ordered wiped: it may reach only the field routes. */
  deviceBlocked: boolean;
  deviceId: string | null;
  queueItems?: string[];
  /** The sign-in is over, but its phone is revoked or ordered wiped: it may only hear that, send its queue and confirm the wipe. */
  spent?: true;
  /**
   * Set only with `spent`, on a phone with no such order: the locked countries this person downloaded a list or the registration form
   * of on it. The phone may only hear that it is to delete them, and hand in what it holds of them (SessionGuard).
   */
  lockedCountryIds?: string[];
}

export const sha256Hex = (v: string): string => createHash('sha256').update(v).digest('hex');

/** Constant-time string comparison (hashes first so lengths always match). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** The CSRF token is bound to the session: an attacker who cannot read the session cannot derive it. */
export const csrfFor = (sessionToken: string): string =>
  createHash('sha256').update(`bms-csrf:${sessionToken}`).digest('base64url');

interface Verdict {
  ok: boolean;
  countryIds: string[];
}

@Injectable()
export class SessionService {
  private readonly verifier;
  private readonly fieldClientId: string | undefined;
  // Per-process: sessionId -> last deactivation/lock verdict, refreshed at most every RECHECK_MS.
  private readonly checked = new Map<string, { at: number; countryIds: string[] }>();

  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(AUTH_OPTIONS) opts: AuthOptions,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.fieldClientId = opts.fieldClientId;
    this.verifier = CognitoJwtVerifier.create({
      userPoolId: opts.userPoolId,
      clientId: opts.fieldClientId ? [opts.clientId, opts.fieldClientId] : opts.clientId,
      tokenUse: 'id',
    });
    if (opts.jwks) this.verifier.cacheJwks(opts.jwks);
  }

  /**
   * Active countries for the user, and whether they may hold a session at all (spec lockdown rule). Someone whose every country is
   * locked but who may unlock one keeps a web session with no country in it, to do that; a phone's session ends as for anyone.
   */
  private async verdict(userId: string, onPhone: boolean): Promise<Verdict> {
    const [roles, locked] = await Promise.all([
      sql<{ country_id: string; role: string }>`select country_id, role from app.user_roles(${userId}::uuid)`.execute(this.db),
      sql<{ id: string }>`select id from countries where locked_at is not null`.execute(this.db),
    ]);
    const all = [...new Set(roles.rows.map((r) => r.country_id))];
    // System admins are global and exempt from lockdown: every country, locked ones included.
    if (roles.rows.some((r) => r.role === 'system_admin')) {
      const every = await sql<{ id: string }>`select id from countries`.execute(this.db);
      return { ok: true, countryIds: every.rows.map((r) => r.id) };
    }
    const lockedIds = new Set(locked.rows.map((r) => r.id));
    const open = all.filter((c) => !lockedIds.has(c));
    if (all.length === 0 || open.length > 0) return { ok: true, countryIds: open };
    if (onPhone) return { ok: false, countryIds: [] };
    const can = await sql<{ n: number }>`select cardinality(app.unlockable_country_ids(${userId}::uuid)) as n`.execute(this.db);
    return { ok: can.rows[0]!.n > 0, countryIds: [] };
  }

  /** Verify the Cognito ID token, find the invited/bound user, and open a session. */
  async exchange(idToken: string, deviceId?: string, client: 'web' | 'field' = 'web'): Promise<(ExchangeResult & { token?: string })> {
    let claims: { sub: string; aud?: unknown; email?: unknown; email_verified?: unknown };
    try {
      claims = (await this.verifier.verify(idToken)) as typeof claims;
    } catch {
      return { kind: 'invalid_token' };
    }
    // Each app signs in with its own Cognito client: a token from the other one is refused, not silently accepted.
    const aud = typeof claims.aud === 'string' ? claims.aud : undefined;
    const tokenClient: 'web' | 'field' = this.fieldClientId !== undefined && aud === this.fieldClientId ? 'field' : 'web';
    if (tokenClient !== client) return { kind: 'wrong_client', expected: tokenClient };
    const userId = await this.resolveUser(claims);
    if (!userId) return { kind: 'forbidden' };
    if (!(await this.verdict(userId, client === 'field' || deviceId !== undefined)).ok) return { kind: 'forbidden' };
    const token = randomBytes(32).toString('base64url');
    const now = this.clock.now();
    await sql`insert into sessions (token_hash, user_id, created_at, last_seen_at, device_id)
              values (${sha256Hex(token)}, ${userId}, ${now}, ${now}, ${deviceId ?? null})`.execute(this.db);
    return { kind: 'ok', userId, token };
  }

  /** Previously bound field accounts only, deactivated ones included. Never bind an invite or create a device here. */
  async openQueue(idToken: string, deviceId: string, items: string[]): Promise<QueueExchangeResult> {
    if (!this.fieldClientId) return { kind: 'denied' };
    const claims = await this.verifier.verify(idToken).catch(() => null);
    if (!claims || claims.aud !== this.fieldClientId) return { kind: 'denied' };
    const user = (await sql<{ id: string }>`select id from users where cognito_sub = ${claims.sub}`.execute(this.db)).rows[0];
    if (!user) return { kind: 'denied' };
    const token = randomBytes(32).toString('base64url');
    const now = this.clock.now();
    return withTxOn(this.db, { userId: user.id, countryIds: [], requestId: randomUUID() }, async (tx): Promise<QueueExchangeResult> => {
      // only the caller's own phone is found: someone else's looks the same as an unknown one
      const device = (await sql<{ revoked: boolean; wipe: boolean }>`select revoked, wipe from app.touch_device(${deviceId}::uuid, ${user.id}::uuid, null)`.execute(tx)).rows[0];
      if (!device) return { kind: 'denied' };
      if (device.wipe) return { kind: 'wipe' };
      if (device.revoked) return { kind: 'revoked' };
      await sql`insert into sessions (token_hash, user_id, created_at, last_seen_at, device_id, queue_items)
        values (${sha256Hex(token)}, ${user.id}::uuid, ${now}, ${now}, ${deviceId}::uuid, ${items}::uuid[])`.execute(tx);
      // The phone names no country, so every country of the person sees it; with no role left, only System Admins do.
      await sql`select app.audit_business('field_queue_opened', null, jsonb_build_object('countryId', c, 'deviceId', ${deviceId}::uuid, 'itemCount', ${items.length}::int))
        from unnest(coalesce(nullif(app.user_country_ids(${user.id}::uuid), '{}'), array[null::uuid])) c`.execute(tx);
      return { kind: 'ok', userId: user.id, token };
    });
  }

  private async resolveUser(claims: { sub: string; email?: unknown; email_verified?: unknown }): Promise<string | null> {
    const bySub = await sql<{ id: string; deactivated_at: Date | null }>`
      select id, deactivated_at from users where cognito_sub = ${claims.sub}`.execute(this.db);
    if (bySub.rows[0]) return bySub.rows[0].deactivated_at ? null : bySub.rows[0].id;

    // First sign-in: match the invite by email, only when Cognito verified that email.
    const verified = claims.email_verified === true || claims.email_verified === 'true';
    if (typeof claims.email !== 'string' || !claims.email || !verified) return null;
    const invited = await sql<{ id: string; cognito_sub: string | null; deactivated_at: Date | null }>`
      select id, cognito_sub, deactivated_at from users where email = ${claims.email}::citext`.execute(this.db);
    const u = invited.rows[0];
    if (!u || u.cognito_sub !== null || u.deactivated_at) return null;
    try {
      const bound = await withTxOn(this.db, { userId: u.id, countryIds: [], requestId: randomUUID() }, (tx) =>
        sql<{ id: string }>`update users set cognito_sub = ${claims.sub}
                            where id = ${u.id} and cognito_sub is null and deactivated_at is null
                            returning id`.execute(tx),
      );
      return bound.rows[0]?.id ?? null;
    } catch {
      return null; // e.g. the sub is already bound to another user (unique violation)
    }
  }

  /**
   * Validate a session token: idle timeout (sliding), absolute 12 h lifetime from creation, periodic deactivation/lock re-check.
   * `again`: the session ended while this request ran, so it is read once more (the phone may just have been ordered to stop).
   */
  async authenticate(token: string, again = false): Promise<AuthedSession | null> {
    const hash = sha256Hex(token);
    const found = await sql<{ id: string; user_id: string; created_at: Date; last_seen_at: Date; ended_at: Date | null; deactivated_at: Date | null; device_id: string | null; queue_items: string[] | null }>`
      select s.id, s.user_id, s.created_at, s.last_seen_at, s.ended_at, s.device_id, s.queue_items, u.deactivated_at
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hash}`.execute(this.db);
    const row = found.rows[0];
    if (!row) return null;
    const now = this.clock.now();
    if (row.ended_at) return this.over(row, now);
    if (now.getTime() - row.created_at.getTime() > ABSOLUTE_LIFETIME_MS || now.getTime() - row.last_seen_at.getTime() > IDLE_TIMEOUT_MS) return this.over(row, now);
    if (row.queue_items !== null) {
      if (!row.device_id || now.getTime() - row.created_at.getTime() >= 10 * 60_000 ||
          (await sql<{ blocked: boolean }>`select app.device_blocked(${row.device_id}::uuid) as blocked`.execute(this.db)).rows[0]?.blocked) {
        await this.endById(row.id, now);
        return null;
      }
      const countries = await sql<{ ids: string[] }>`select app.user_country_ids(${row.user_id}::uuid) as ids`.execute(this.db);
      return { sessionId: row.id, userId: row.user_id, countryIds: countries.rows[0]!.ids,
        deviceId: row.device_id, deviceBlocked: false, queueItems: row.queue_items };
    }
    let cached = this.checked.get(row.id);
    if (!cached || now.getTime() - cached.at >= RECHECK_MS) {
      const v = row.deactivated_at ? { ok: false, countryIds: [] } : await this.verdict(row.user_id, row.device_id !== null);
      if (!v.ok) return this.over(row, now);
      cached = { at: now.getTime(), countryIds: v.countryIds };
      this.checked.set(row.id, cached);
      if (this.checked.size > 500) {
        for (const [k, v] of this.checked) if (now.getTime() - v.at > IDLE_TIMEOUT_MS) this.checked.delete(k);
      }
    }
    const touched = await sql`update sessions set last_seen_at = ${now}
                              where id = ${row.id} and ended_at is null`.execute(this.db);
    if (!touched.numAffectedRows) return again ? null : this.authenticate(token, true);
    const deviceBlocked = row.device_id ? (await sql<{ b: boolean }>`select app.device_blocked(${row.device_id}::uuid) as b`.execute(this.db)).rows[0]!.b : false;
    return { sessionId: row.id, userId: row.user_id, countryIds: cached.countryIds, deviceBlocked, deviceId: row.device_id };
  }

  /** The sign-in is over. Its phone may still hear an order to stop, or that a country is locked, and hand in what it holds; nothing else. */
  private async over(row: { id: string; user_id: string; device_id: string | null; queue_items: string[] | null; ended_at: Date | null }, now: Date): Promise<AuthedSession | null> {
    if (!row.ended_at) await this.endById(row.id, now);
    if (!row.device_id || row.queue_items !== null) return null;
    const r = (await sql<{ blocked: boolean; ids: string[] }>`
      select app.device_blocked(${row.device_id}::uuid) as blocked, app.user_country_ids(${row.user_id}::uuid) as ids`.execute(this.db)).rows[0]!;
    if (r.blocked) return { sessionId: row.id, userId: row.user_id, countryIds: r.ids, deviceId: row.device_id, deviceBlocked: true, spent: true };
    const lockedCountryIds = await this.lockedDownloads(row.user_id, row.device_id);
    if (lockedCountryIds.length === 0) return null;
    return { sessionId: row.id, userId: row.user_id, countryIds: [], lockedCountryIds, deviceId: row.device_id, deviceBlocked: false, spent: true };
  }

  /** The countries locked now of which this person downloaded a list or the registration form on this phone. */
  private async lockedDownloads(userId: string, deviceId: string): Promise<string[]> {
    const locked = (await sql<{ id: string }>`select id from countries where locked_at is not null`.execute(this.db)).rows.map((r) => r.id);
    if (locked.length === 0) return [];
    return withTxOn(this.db, { userId, countryIds: locked, requestId: randomUUID() }, async (tx) =>
      (await sql<{ id: string }>`
        select country_id as id from field_packages where device_id = ${deviceId}::uuid and user_id = ${userId}::uuid
        union select country_id from field_intake_kits where device_id = ${deviceId}::uuid and user_id = ${userId}::uuid`.execute(tx)).rows.map((r) => r.id));
  }

  /** A country was locked or unlocked: every session's countries are read again on its next request. */
  recheckAll(): void {
    this.checked.clear();
  }

  async end(token: string): Promise<void> {
    const r = await sql<{ id: string }>`update sessions set ended_at = ${this.clock.now()}
                                        where token_hash = ${sha256Hex(token)} and ended_at is null
                                        returning id`.execute(this.db);
    for (const x of r.rows) this.checked.delete(x.id);
  }

  private async endById(id: string, now: Date): Promise<void> {
    this.checked.delete(id);
    await sql`update sessions set ended_at = ${now} where id = ${id} and ended_at is null`.execute(this.db);
  }
}

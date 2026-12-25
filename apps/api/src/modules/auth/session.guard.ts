import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { countryLocked } from '../../platform/country-ids';
import { DB_TOKEN, type DB } from '../../platform/db';
import { PERMISSION_KEY, PUBLIC_KEY, type PermissionMeta } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { parseCookies, SESSION_COOKIE } from './auth.config';
import { deviceRevoked, queueSigninDenied } from '../field/field.errors';
import { SessionService } from './session.service';

const queueAccess = Symbol('queueAccess');
type Action = 'sync' | 'receipt' | 'logout';
export const QueueAccess = (action: Action) => SetMetadata(queueAccess, action);

export type AuthedRequest = {
  method: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  params?: Record<string, string>;
  ctx?: RequestCtx;
  sessionToken?: string;
  sessionDeviceId?: string | null;
  queueItems?: string[];
  /** The sign-in is over and only its blocked phone is still heard (see AuthedSession.spent). */
  sessionSpent?: boolean;
  /** The sign-in is over and its phone is heard only about these locked countries (see AuthedSession.lockedCountryIds). */
  lockedCountryIds?: string[];
  /** True when the session came from `Authorization: Bearer` (the field app), which needs no CSRF token. */
  bearer?: boolean;
};

/** Requires a live session on every non-@Public route and sets req.ctx from the verified session row. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.cookie;
    const cookieToken = parseCookies(typeof header === 'string' ? header : undefined)[SESSION_COOKIE];
    // A bearer token is read only when there is no session cookie, so a browser session never changes meaning.
    const auth = req.headers.authorization;
    const bearer = !cookieToken && typeof auth === 'string' ? /^Bearer\s+(\S+)\s*$/i.exec(auth)?.[1] : undefined;
    const token = cookieToken || bearer;
    if (!token) throw new UnauthorizedException();
    const session = await this.sessions.authenticate(token);
    if (!session) throw new UnauthorizedException();
    if (session.spent && !bearer) throw new UnauthorizedException();
    if (session.queueItems) {
      const action = this.reflector.get<Action | undefined>(queueAccess, context.getHandler());
      if (!action || !bearer || req.headers['x-device-id'] !== session.deviceId) throw queueSigninDenied();
      req.queueItems = session.queueItems;
    }
    // A revoked or wiping phone's session (it can sign in again) reaches only the field routes, where the field guard tells it what to do.
    if (session.deviceBlocked && !(req.url ?? '').startsWith('/api/field/')) throw deviceRevoked();
    if (session.lockedCountryIds) await this.lockedOnly(context, req, session.deviceId, session.lockedCountryIds);
    req.sessionToken = token;
    req.sessionDeviceId = session.deviceId;
    req.sessionSpent = session.spent;
    req.bearer = !cookieToken;
    req.ctx = { userId: session.userId, countryIds: session.countryIds, requestId: randomUUID() };
    return true;
  }

  /**
   * A sign-in that is over, on a phone that holds a list or the registration form of a locked country: it may hand in what it holds (the
   * sync and the files check each item's country) and ask what changed, which answers "delete". Any other field route says that the
   * country is locked (423, so an older app goes on asking, which a 401 would end); outside the field routes, and for another country,
   * the sign-in is simply over.
   */
  private async lockedOnly(context: ExecutionContext, req: AuthedRequest, deviceId: string | null, locked: string[]): Promise<void> {
    if (!(req.url ?? '').startsWith('/api/field/') || req.headers['x-device-id'] !== deviceId) throw new UnauthorizedException();
    req.lockedCountryIds = locked;
    if (this.reflector.get<Action | undefined>(queueAccess, context.getHandler())) return;
    const h = req.headers['x-country-id'];
    const asked = typeof h === 'string' ? h.toLowerCase() : undefined;
    if (asked !== undefined && !locked.includes(asked)) throw new UnauthorizedException();
    const meta = this.reflector.getAllAndOverride<PermissionMeta | undefined>(PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (meta?.whileLocked && asked !== undefined) return;
    const c = (await sql<{ name_en: string; name_ar: string }>`select name_en, name_ar from countries where id = ${asked ?? locked[0]}::uuid`.execute(this.db)).rows[0]!;
    throw countryLocked(c, req.headers['accept-language']);
  }
}

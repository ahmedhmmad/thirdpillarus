import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { PUBLIC_KEY } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { parseCookies, SESSION_COOKIE } from './auth.config';
import { FieldError } from '../field/field.errors';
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
  /** True when the session came from `Authorization: Bearer` (the field app), which needs no CSRF token. */
  bearer?: boolean;
};

/** Requires a live session on every non-@Public route and sets req.ctx from the verified session row. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionService) private readonly sessions: SessionService,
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
    if (session.queueItems) {
      const action = this.reflector.get<Action | undefined>(queueAccess, context.getHandler());
      if (!action || !bearer || req.headers['x-device-id'] !== session.deviceId) throw new ForbiddenException();
      req.queueItems = session.queueItems;
    }
    // A revoked or wiping phone's session (it can sign in again) reaches only the field routes, where the field guard tells it what to do.
    if (session.deviceBlocked && !(req.url ?? '').startsWith('/api/field/')) {
      throw new FieldError('device_revoked', 'This phone was removed from field work by an administrator, so it cannot download or load anything. Anything already recorded on it can still be sent. Ask a Country Manager or System Admin to restore access or give you another phone.');
    }
    req.sessionToken = token;
    req.sessionDeviceId = session.deviceId;
    req.bearer = !cookieToken;
    req.ctx = { userId: session.userId, countryIds: session.countryIds, requestId: randomUUID() };
    return true;
  }
}

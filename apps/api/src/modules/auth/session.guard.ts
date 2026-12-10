import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { PUBLIC_KEY } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { parseCookies, SESSION_COOKIE } from './auth.config';
import { SessionService } from './session.service';

export type AuthedRequest = {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  params?: Record<string, string>;
  ctx?: RequestCtx;
  sessionToken?: string;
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
    const token = parseCookies(typeof header === 'string' ? header : undefined)[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException();
    const session = await this.sessions.authenticate(token);
    if (!session) throw new UnauthorizedException();
    req.sessionToken = token;
    req.ctx = { userId: session.userId, countryIds: session.countryIds, requestId: randomUUID() };
    return true;
  }
}

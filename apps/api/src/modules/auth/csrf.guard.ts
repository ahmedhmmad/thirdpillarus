import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PUBLIC_KEY } from '../../platform/permission';
import { CSRF_COOKIE, parseCookies } from './auth.config';
import type { AuthedRequest } from './session.guard';
import { csrfFor, safeEqual } from './session.service';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * State-changing requests must echo the bms_csrf cookie in x-csrf-token. The value must also
 * match the one derived from the session token, so a planted cookie cannot satisfy it.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (SAFE.has(req.method.toUpperCase())) return true;
    // Bearer requests carry no ambient credentials a third-party page could ride on, so CSRF does not apply to them.
    if (req.bearer) return true;
    const header = req.headers['x-csrf-token'];
    const cookieHeader = req.headers.cookie;
    const cookie = parseCookies(typeof cookieHeader === 'string' ? cookieHeader : undefined)[CSRF_COOKIE] ?? '';
    const presented = typeof header === 'string' ? header : '';
    const expected = csrfFor(req.sessionToken ?? '');
    // Evaluate both comparisons unconditionally.
    const matchesCookie = safeEqual(presented, cookie);
    const matchesSession = safeEqual(presented, expected);
    if (presented && matchesCookie && matchesSession) return true;
    throw new ForbiddenException();
  }
}

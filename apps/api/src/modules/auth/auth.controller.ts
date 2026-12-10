import { Body, Controller, HttpCode, Inject, Post, Req, Res, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Authenticated, Public } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';
import { CSRF_COOKIE, SESSION_COOKIE } from './auth.config';
import type { AuthedRequest } from './session.guard';
import { csrfFor, SessionService } from './session.service';

const ExchangeSchema = z.object({ idToken: z.string().min(1).max(8192) });
type Res = { append(name: string, value: string): void };

const cookie = (name: string, value: string, httpOnly: boolean, maxAge?: number): string =>
  `${name}=${value}; Path=/; ${httpOnly ? 'HttpOnly; ' : ''}Secure; SameSite=Lax${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;

@ApiTags('auth')
@Controller('api/auth')
export class AuthController {
  constructor(@Inject(SessionService) private readonly sessions: SessionService) {}

  @Post('exchange')
  @HttpCode(201)
  @Public()
  @ApiBody({ schema: { type: 'object', required: ['idToken'], properties: { idToken: { type: 'string' } } } })
  @ApiCreatedResponse({ schema: { type: 'object', properties: { userId: { type: 'string', format: 'uuid' } } } })
  async exchange(
    @Body(new ZodPipe(ExchangeSchema)) body: z.infer<typeof ExchangeSchema>,
    @Res({ passthrough: true }) res: Res,
  ): Promise<{ userId: string }> {
    const r = await this.sessions.exchange(body.idToken);
    if (r.kind === 'invalid_token') throw new UnauthorizedException();
    if (r.kind !== 'ok' || !r.token) throw new ForbiddenException();
    res.append('Set-Cookie', cookie(SESSION_COOKIE, r.token, true));
    res.append('Set-Cookie', cookie(CSRF_COOKIE, csrfFor(r.token), false));
    return { userId: r.userId };
  }

  @Post('logout')
  @HttpCode(201)
  @Authenticated()
  @ApiCreatedResponse({ schema: { type: 'object', properties: { ok: { type: 'boolean' } } } })
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res): Promise<{ ok: true }> {
    if (req.sessionToken) await this.sessions.end(req.sessionToken);
    res.append('Set-Cookie', cookie(SESSION_COOKIE, '', true, 0));
    res.append('Set-Cookie', cookie(CSRF_COOKIE, '', false, 0));
    return { ok: true };
  }
}

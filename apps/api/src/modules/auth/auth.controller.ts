import { Body, Controller, HttpCode, Inject, Post, Req, Res, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { QueueAccess } from './session.guard';
import { ExchangeSchema, type ExchangeInput } from '@bms/shared';
import { toSchema } from '../distributions/distributions.openapi';
import { Authenticated, Public } from '../../platform/permission';
import { FieldError } from '../field/field.errors';
import { ZodPipe } from '../../platform/zod.pipe';
import { buildCookie, cookieDomainFromEnv, CSRF_COOKIE, SESSION_COOKIE } from './auth.config';
import type { AuthedRequest } from './session.guard';
import { csrfFor, SessionService } from './session.service';

type Res = { append(name: string, value: string): void };
const QueueExchange = z.object({
  idToken: z.string().min(1).max(16384),
  deviceId: z.string().uuid(),
  itemIds: z.array(z.string().uuid()).min(1).max(1000),
}).strict();

const domain = cookieDomainFromEnv();
const cookie = (name: string, value: string, httpOnly: boolean, maxAge?: number): string =>
  buildCookie(name, value, { httpOnly, maxAge, domain });

@ApiTags('auth')
@Controller('api/auth')
export class AuthController {
  constructor(@Inject(SessionService) private readonly sessions: SessionService) {}

  @Post('exchange')
  @HttpCode(201)
  @Public()
  @ApiBody({ schema: toSchema(ExchangeSchema) })
  @ApiCreatedResponse({ schema: { type: 'object', properties: { userId: { type: 'string', format: 'uuid' }, token: { type: 'string', description: 'only for client field: the bearer token (no cookie is set)' } } } })
  async exchange(
    @Body(new ZodPipe(ExchangeSchema)) body: ExchangeInput,
    @Res({ passthrough: true }) res: Res,
  ): Promise<{ userId: string; token?: string }> {
    const r = await this.sessions.exchange(body.idToken, body.client === 'field' ? body.deviceId : undefined, body.client);
    if (r.kind === 'invalid_token') throw new UnauthorizedException();
    if (r.kind === 'wrong_client') {
      throw new FieldError('client_mismatch', `This sign-in token was issued for the ${r.expected} app, not the ${body.client} app.`, { expected: r.expected });
    }
    if (r.kind !== 'ok' || !r.token) throw new ForbiddenException();
    // The field app keeps the token itself and sends it as a bearer; it gets no cookie.
    if (body.client === 'field') return { userId: r.userId, token: r.token };
    res.append('Set-Cookie', cookie(SESSION_COOKIE, r.token, true));
    res.append('Set-Cookie', cookie(CSRF_COOKIE, csrfFor(r.token), false));
    return { userId: r.userId };
  }

  @Post('queue-exchange') @Public()
  @ApiBody({ schema: toSchema(QueueExchange) })
  async queueExchange(@Body(new ZodPipe(QueueExchange)) body: z.infer<typeof QueueExchange>) {
    const result = await this.sessions.openQueue(body.idToken, body.deviceId, [...new Set(body.itemIds)]);
    if (!result) throw new ForbiddenException();
    return result;
  }

  @Post('logout') @QueueAccess('logout')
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

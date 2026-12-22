import { Controller, Get, HttpException, Inject, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import type { PublicForm } from '@bms/shared';
import { Public } from '../../platform/permission';
import { clientIp, type IpRequest } from './client-ip';
import { logRefusal, noStore } from './digital-id.controller';
import { PublicDb } from './public-db';
import { RateLimitService } from './rate-limit.service';

type Reply = { setHeader(name: string, value: string | number | string[]): void };

const CountryParam = z.string().regex(/^[A-Za-z]{2}$/);
const VersionQuery = z.coerce.number().int().positive().max(1_000_000);

/**
 * The form settings the public application page applies (Phase 5a). No sign-in; the same address limit as the application page.
 * Without `?version` it answers the published version ({version: null, overrides: {}} when none: the page uses today's form).
 * With `?version=n` it answers that published or archived version, so a draft saved earlier keeps the version it started on.
 * A draft version is never returned.
 */
@ApiExcludeController()
@Controller('api/public/form')
export class FormController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {}

  @Get(':countryCode')
  @Public()
  async get(@Req() req: IpRequest, @Res({ passthrough: true }) res: Reply, @Param('countryCode') code: string, @Query('version') version?: string): Promise<PublicForm> {
    noStore(res);
    const wait = await this.limits.hit('apply_ip', clientIp(req));
    if (wait > 0) {
      logRefusal('apply_ip_rate');
      res.setHeader('Retry-After', wait);
      throw new HttpException({ code: 'too_many_requests', message: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' }, retryAfterSeconds: wait }, 429);
    }
    const cc = CountryParam.safeParse(code);
    const v = version === undefined ? undefined : VersionQuery.safeParse(version);
    const out = cc.success && (v === undefined || v.success) ? await this.db.form(cc.data, v?.data) : null;
    if (!out) {
      throw new HttpException({ code: 'country_not_found', message: { en: 'This application link is not valid. Ask Third Pillar for the right link.', ar: 'رابط التقديم هذا غير صالح. اطلب من ثيرد بيلر الرابط الصحيح.' } }, 404);
    }
    return out;
  }
}

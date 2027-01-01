import { Body, Controller, HttpCode, HttpException, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { UploadLinkOpenSchema, type EmailStopView, type UploadLinkOpenInput } from '@bms/shared';
import { Public } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';
import { clientIp, type IpRequest } from './client-ip';
import { originOk } from './csrf';
import { logRefusal, noStore, tokenInUrl } from './digital-id.controller';
import { PublicDb } from './public-db';
import { PUBLIC_APP_ORIGIN } from './public.tokens';
import { RateLimitService } from './rate-limit.service';

type LinkRequest = IpRequest & { url: string; headers: Record<string, string | string[] | undefined> };
type Reply = { setHeader(name: string, value: string | number | string[]): void };

const MESSAGES = {
  link_not_valid: { en: 'This link is not valid. Reply to the email you received and we will stop the emails for you.', ar: 'هذا الرابط غير صالح. ردّ على الرسالة التي وصلتك وسنوقف الرسائل عنك.' },
  bad_origin: { en: 'This request did not come from our page. Open the link again and retry.', ar: 'لم يأتِ هذا الطلب من صفحتنا. افتح الرابط من جديد وحاول مرة أخرى.' },
  token_in_url: { en: 'The link must not be sent in the address query. Open the link exactly as it was sent to you.', ar: 'يجب ألا يُرسل الرابط ضمن عنوان الطلب. افتح الرابط كما وصلك تمامًا.' },
  too_many_attempts: { en: 'Too many attempts. Try again in an hour.', ar: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.' },
  too_many_requests: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' },
} as const satisfies Record<string, { en: string; ar: string }>;

function refuse(res: Reply, status: number, code: keyof typeof MESSAGES, reason: string | null, retryAfter?: number): never {
  if (reason) logRefusal(reason);
  if (retryAfter !== undefined) res.setHeader('Retry-After', retryAfter);
  throw new HttpException({ code, message: MESSAGES[code], ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) }, status);
}

/**
 * The unsubscribe link of a family email, `/apply/e#<code>`, and the mail program's own unsubscribe button. The code can do one thing: stop
 * email to the address it was sent to. Opening the page stops nothing (mail scanners open every link): it takes a press.
 */
@ApiExcludeController()
@Controller('api/public/apply/email')
export class EmailStopController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(PUBLIC_APP_ORIGIN) private readonly appOrigin: string,
  ) {}

  private async run(req: LinkRequest, res: Reply, token: string, stop: boolean): Promise<EmailStopView> {
    const ip = clientIp(req);
    const ipWait = await this.limits.hit('ip', ip);
    if (ipWait > 0) refuse(res, 429, 'too_many_requests', 'ip_rate', ipWait);
    const hash = createHash('sha256').update(token, 'utf8').digest('hex');
    const r = await this.db.emailStop(hash, stop);
    if (r.state === 'unknown') {
      console.log(JSON.stringify({ metric: 'InvalidTokenBurst' }));
      const wait = await this.limits.hit('invalid', ip);
      if (wait > 0) refuse(res, 429, 'too_many_attempts', 'invalid_attempts', wait);
      refuse(res, 404, 'link_not_valid', null);
    }
    return { language: r.language, stopped: r.stopped };
  }

  private fromPage(req: LinkRequest, res: Reply, token: string, stop: boolean): Promise<EmailStopView> {
    noStore(res);
    if (tokenInUrl(req)) refuse(res, 400, 'token_in_url', 'token_in_url');
    if (!originOk(req.headers.origin, this.appOrigin)) refuse(res, 403, 'bad_origin', 'bad_origin');
    return this.run(req, res, token, stop);
  }

  @Post('open')
  @Public()
  @HttpCode(200)
  open(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(UploadLinkOpenSchema)) body: UploadLinkOpenInput): Promise<EmailStopView> {
    return this.fromPage(req, res, body.token, false);
  }

  @Post('stop')
  @Public()
  @HttpCode(200)
  stop(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(UploadLinkOpenSchema)) body: UploadLinkOpenInput): Promise<EmailStopView> {
    return this.fromPage(req, res, body.token, true);
  }

  /**
   * The button of the mail program (RFC 8058, the List-Unsubscribe-Post header): its server posts here, with no page and no Origin. This is the
   * one place where a code is in an address, as the standard requires; all it can do is stop these emails.
   */
  @Post('one-click/:code')
  @Public()
  @HttpCode(200)
  async oneClick(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Param('code') code: string): Promise<{ ok: true }> {
    noStore(res);
    await this.run(req, res, code.slice(0, 200), true);
    return { ok: true };
  }
}

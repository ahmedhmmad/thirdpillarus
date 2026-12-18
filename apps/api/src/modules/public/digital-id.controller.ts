import { Body, Controller, HttpCode, HttpException, Inject, Post, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Public } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { clientIp, type IpRequest } from './client-ip';
import { PublicDb, type PublicCard } from './public-db';
import { RateLimitService } from './rate-limit.service';

const BodySchema = z.object({ token: z.string().min(1).max(200) }).strict();

type PublicRequest = IpRequest & { url: string; query?: Record<string, unknown> };
type Reply = { setHeader(name: string, value: string | number): void };

/** What a refusal says, in both languages: the page shows the one for its language. */
const MESSAGES = {
  link_not_valid: {
    en: 'This link is not valid. It may have been replaced or cancelled. Ask Third Pillar for a new link.',
    ar: 'هذا الرابط غير صالح. ربما تم استبداله أو إلغاؤه. اطلب رابطًا جديدًا من ثيرد بيلر.',
  },
  too_many_attempts: { en: 'Too many attempts. Try again in an hour.', ar: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.' },
  too_many_requests: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' },
  token_in_url: {
    en: 'The link must not be sent in the address query. Open the link exactly as it was sent to you.',
    ar: 'يجب ألا يُرسل الرابط ضمن عنوان الطلب. افتح الرابط كما وصلك تمامًا.',
  },
} as const;

type Refusal = keyof typeof MESSAGES;

/** One line per refusal, with the metric name the alarm filters on (docs/runbooks/waf.md, monitoring-stack.ts). No address, token or personal data. */
function logRefusal(reason: string): void {
  console.log(JSON.stringify({ metric: 'PublicRefusals', reason }));
}

/** The image type by its first bytes (the store keeps no trusted type for us). */
function imageType(b: Buffer): string | null {
  if (b.length > 8 && b[0] === 0x89 && b.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

/** Header values for a public answer: nothing cached, nothing indexed, no referrer. */
function noStore(res: Reply): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function refuse(res: Reply, status: number, code: Refusal, reason: string | null, retryAfter?: number): never {
  if (reason) logRefusal(reason);
  if (retryAfter !== undefined) res.setHeader('Retry-After', retryAfter);
  throw new HttpException({ code, message: MESSAGES[code], ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) }, status);
}

/** A token in the query string would reach logs and caches: refused whatever it holds (design 5.6: tokens live in the fragment). */
function tokenInUrl(req: PublicRequest): boolean {
  const q = (req.url.split('?')[1] ?? '').split('#')[0] ?? '';
  return q.length > 0 && (/(^|&)[^=&]*token/i.test(q) || /tp1[.%]/i.test(q));
}

/**
 * The public digital ID. No sign-in: the token in the body is the credential, and it comes from the page's URL fragment, so it
 * never appears in a URL the server sees. The database is reached by the `app_public` pool through definer functions only.
 */
@ApiExcludeController()
@Controller('api/public/digital-id')
export class DigitalIdController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  @Post()
  @Public()
  @HttpCode(200)
  async open(@Req() req: PublicRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(BodySchema)) body: z.output<typeof BodySchema>): Promise<Omit<PublicCard, 'photoKey'> & { hasPhoto?: true; qrToken: string }> {
    noStore(res);
    if (tokenInUrl(req)) refuse(res, 400, 'token_in_url', 'token_in_url');
    const ip = clientIp(req);
    const ipWait = await this.limits.hit('ip', ip);
    if (ipWait > 0) refuse(res, 429, 'too_many_requests', 'ip_rate', ipWait);

    const hash = createHash('sha256').update(body.token, 'utf8').digest('hex');
    const card = await this.db.card(hash); // unknown, revoked, wrong kind: one lookup, the same null
    if (!card) {
      console.log(JSON.stringify({ metric: 'InvalidTokenBurst' }));
      const wait = await this.limits.hit('invalid', ip);
      if (wait > 0) refuse(res, 429, 'too_many_attempts', 'invalid_attempts', wait);
      refuse(res, 404, 'link_not_valid', null);
    }
    const tokenWait = await this.limits.hit('token', hash);
    if (tokenWait > 0) refuse(res, 429, 'too_many_requests', 'token_rate', tokenWait);

    // The photo never leaves through a link: the page asks for the bytes at /photo (the CSP allows no other image origin).
    const { photoKey, ...rest } = card;
    return { ...rest, ...(photoKey ? { hasPhoto: true } : {}), qrToken: body.token };
  }

  /** The holder's portrait, only when the country shows photos and the token is live; otherwise the same 404 as an invalid link. */
  @Post('photo')
  @Public()
  @HttpCode(200)
  async photo(@Req() req: PublicRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(BodySchema)) body: z.output<typeof BodySchema>): Promise<StreamableFile> {
    noStore(res);
    if (tokenInUrl(req)) refuse(res, 400, 'token_in_url', 'token_in_url');
    const ip = clientIp(req);
    const ipWait = await this.limits.hit('ip', ip);
    if (ipWait > 0) refuse(res, 429, 'too_many_requests', 'ip_rate', ipWait);
    const hash = createHash('sha256').update(body.token, 'utf8').digest('hex');
    const card = await this.db.card(hash);
    if (!card) {
      console.log(JSON.stringify({ metric: 'InvalidTokenBurst' }));
      const wait = await this.limits.hit('invalid', ip);
      if (wait > 0) refuse(res, 429, 'too_many_attempts', 'invalid_attempts', wait);
      refuse(res, 404, 'link_not_valid', null);
    }
    const tokenWait = await this.limits.hit('token', hash);
    if (tokenWait > 0) refuse(res, 429, 'too_many_requests', 'token_rate', tokenWait);
    const bytes = card.photoKey ? await this.files.get(card.photoKey).catch(() => null) : null;
    const type = bytes ? imageType(bytes) : null;
    if (!bytes || !type) refuse(res, 404, 'link_not_valid', null);
    res.setHeader('Content-Type', type);
    return new StreamableFile(bytes);
  }
}

import { Body, Controller, HttpCode, HttpException, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PublicDraft } from '@bms/shared';
import { Public } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';
import { clientIp, type IpRequest } from './client-ip';
import { draftCookie, originOk } from './csrf';
import { logRefusal, noStore, tokenInUrl } from './digital-id.controller';
import { DraftsService } from './drafts.service';
import { PublicDb } from './public-db';
import { PUBLIC_APP_ORIGIN } from './public.tokens';
import { RateLimitService } from './rate-limit.service';

const BodySchema = z.object({ token: z.string().min(1).max(200) }).strict();

type OpenRequest = IpRequest & { url: string; headers: Record<string, string | string[] | undefined> };
type Reply = { setHeader(name: string, value: string | number | string[]): void };
type Bilingual = { en: string; ar: string };

/** What a refusal says, in both languages. An unknown or cancelled link is one generic text; a replaced or expired one is friendlier, because the family can act on it. */
const MESSAGES = {
  link_not_valid: {
    en: 'This link is not valid. Ask Third Pillar for a new link.',
    ar: 'هذا الرابط غير صالح. اطلب رابطًا جديدًا من ثيرد بيلر.',
  },
  invitation_replaced: {
    en: 'This link was replaced. Use the newest message we sent you.',
    ar: 'تم استبدال هذا الرابط. استخدم أحدث رسالة أرسلناها إليك.',
  },
  invitation_expired: {
    en: 'This invitation expired. Ask the office for a new one.',
    ar: 'انتهت صلاحية هذه الدعوة. اطلب من المكتب دعوة جديدة.',
  },
  invitation_submitted: {
    en: 'This application was already sent. To apply again, ask the office for a new invitation.',
    ar: 'تم إرسال هذا الطلب من قبل. لتقديم طلب جديد اطلب دعوة جديدة من المكتب.',
  },
  applications_closed: { en: 'Applications are paused for now. Please try again later.', ar: 'استقبال الطلبات متوقف مؤقتًا. يرجى المحاولة لاحقًا.' },
  bad_origin: {
    en: 'This request did not come from the application page. Open the link again and retry.',
    ar: 'لم يأتِ هذا الطلب من صفحة التقديم. افتح الرابط من جديد وحاول مرة أخرى.',
  },
  too_many_attempts: { en: 'Too many attempts. Try again in an hour.', ar: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.' },
  too_many_requests: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' },
  token_in_url: {
    en: 'The link must not be sent in the address query. Open the link exactly as it was sent to you.',
    ar: 'يجب ألا يُرسل الرابط ضمن عنوان الطلب. افتح الرابط كما وصلك تمامًا.',
  },
} as const satisfies Record<string, Bilingual>;
type Refusal = keyof typeof MESSAGES;

function refuse(res: Reply, status: number, code: Refusal, reason: string | null, extra: Record<string, unknown> = {}, retryAfter?: number): never {
  if (reason) logRefusal(reason);
  if (retryAfter !== undefined) res.setHeader('Retry-After', retryAfter);
  throw new HttpException({ code, message: MESSAGES[code], ...extra, ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) }, status);
}

/**
 * The invitation link, `/apply/i#<token>` (design 5.4, 5.6). The page script posts the token from the fragment; this answers with the country
 * and language, and sets the draft cookie of the family's draft: the one already behind the link (resume), or a new one with the name and
 * number filled in. The same protections as the digital ID: no token in the URL, the address limit, the invalid-attempt limit for a token that
 * opens nothing, and the per-token limit for one that does. A link that is expired or replaced creates no draft.
 */
@ApiExcludeController()
@Controller('api/public/apply/invitation')
export class InvitationOpenController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(PUBLIC_APP_ORIGIN) private readonly appOrigin: string,
  ) {}

  @Post('open')
  @Public()
  @HttpCode(200)
  async open(@Req() req: OpenRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(BodySchema)) body: z.output<typeof BodySchema>): Promise<{ countryCode: string; language: 'ar' | 'en'; earlierAnswersExpired: boolean; resumed: boolean }> {
    noStore(res);
    if (tokenInUrl(req)) refuse(res, 400, 'token_in_url', 'token_in_url');
    if (!originOk(req.headers.origin, this.appOrigin)) refuse(res, 403, 'bad_origin', 'bad_origin');
    const ip = clientIp(req);
    const ipWait = await this.limits.hit('ip', ip);
    if (ipWait > 0) refuse(res, 429, 'too_many_requests', 'ip_rate', {}, ipWait);

    const hash = createHash('sha256').update(body.token, 'utf8').digest('hex');
    const link = await this.db.invitationOpen(hash);
    if (link.state === 'unknown') {
      console.log(JSON.stringify({ metric: 'InvalidTokenBurst' }));
      const wait = await this.limits.hit('invalid', ip);
      if (wait > 0) refuse(res, 429, 'too_many_attempts', 'invalid_attempts', {}, wait);
      refuse(res, 404, 'link_not_valid', null);
    }
    const tokenWait = await this.limits.hit('token', hash);
    if (tokenWait > 0) refuse(res, 429, 'too_many_requests', 'token_rate', {}, tokenWait);
    if (link.state === 'replaced') refuse(res, 410, 'invitation_replaced', null);
    if (link.state === 'expired') refuse(res, 410, 'invitation_expired', null);
    if (link.state === 'submitted') refuse(res, 409, 'invitation_submitted', null);

    const cfg = await this.db.applyConfig(link.countryCode);
    if (!cfg?.applicationsOpen) {
      const m = cfg?.pausedMessage;
      refuse(res, 409, 'applications_closed', null, { message: { en: m?.en.trim() || MESSAGES.applications_closed.en, ar: m?.ar.trim() || MESSAGES.applications_closed.ar } });
    }

    await this.db.invitationVisit(hash); // counted only now: not for a rate-limited request or a closed country
    let draftId: string | null = null;
    let earlierExpired = false;
    if (link.draftId) {
      const d = await this.drafts.load(link.draftId, link.countryId);
      if (d.state === 'ok') draftId = link.draftId;
      else earlierExpired = true;
    } else if (link.lastStep !== null) {
      earlierExpired = true; // the daily sweep already removed the answers the family had started
    }
    if (!draftId) {
      const wait = await this.limits.hit('new_draft', ip);
      if (wait > 0) refuse(res, 429, 'too_many_requests', 'new_draft_rate', {}, wait);
      const start: PublicDraft = {
        lang: link.language, step: 0, members: [{ key: 'invited', role: 'head', name: link.name }],
        ...(link.phone ? { phone: link.phone } : {}), ...(link.email ? { email: link.email } : {}),
      };
      // the draft starts on the country's published form version, as a draft the page starts does
      const published = (await this.db.form(link.countryCode))?.version;
      if (published) start.formVersion = published;
      const made = await this.drafts.save(null, link.countryId, start);
      if (made.state !== 'saved') throw new HttpException({ code: 'error' }, 500);
      draftId = (await this.db.invitationAttachDraft(hash, made.id, link.draftId)) ?? made.id; // a second tab that won the race decides
    }
    res.setHeader('Set-Cookie', draftCookie(draftId));
    return { countryCode: link.countryCode, language: link.language, earlierAnswersExpired: earlierExpired, resumed: !earlierExpired && link.draftId !== null };
  }
}

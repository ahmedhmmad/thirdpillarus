import { Body, Controller, HttpCode, HttpException, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import {
  UploadLinkConfirmSchema, UploadLinkFileSchema, UploadLinkOpenSchema,
  type UploadLinkConfirmInput, type UploadLinkFileInput, type UploadLinkOpenInput, type UploadLinkView,
} from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { Public } from '../../platform/permission';
import { runInRequestTx, type RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { DocumentsService } from '../families/documents.service';
import { clientIp, type IpRequest } from './client-ip';
import { originOk } from './csrf';
import { logRefusal, noStore, tokenInUrl } from './digital-id.controller';
import { PUBLIC_APPLICATION_USER_ID } from './drafts.service';
import { PublicDb, type UploadLinkOpen } from './public-db';
import { PUBLIC_APP_ORIGIN } from './public.tokens';
import { RateLimitService } from './rate-limit.service';

type LinkRequest = IpRequest & { url: string; headers: Record<string, string | string[] | undefined> };
type Reply = { setHeader(name: string, value: string | number | string[]): void };
type Live = Extract<UploadLinkOpen, { state: 'ok' }>;

/** What a refusal says, in both languages: why, and what the family can do. */
const MESSAGES = {
  link_not_valid: { en: 'This link is not valid. Ask Third Pillar for a new link.', ar: 'هذا الرابط غير صالح. اطلب رابطًا جديدًا من ثيرد بيلر.' },
  link_expired: { en: 'This link has expired: it worked for 14 days. Ask Third Pillar for a new link.', ar: 'انتهت صلاحية هذا الرابط، فقد كان صالحًا لمدة 14 يومًا. اطلب رابطًا جديدًا من ثيرد بيلر.' },
  uploads_paused: { en: 'Files cannot be received right now. Please try again later.', ar: 'لا يمكن استلام الملفات الآن. يرجى المحاولة لاحقًا.' },
  upload_not_expected: { en: 'We no longer need this document. Reload the page to see what is still needed.', ar: 'لم نعد نحتاج إلى هذا المستند. أعد تحميل الصفحة لترى ما زال مطلوبًا.' },
  upload_not_arrived: { en: 'The file did not arrive in full. Send it again.', ar: 'لم يصل الملف كاملًا. أرسله مرة أخرى.' },
  bad_origin: { en: 'This request did not come from our page. Open the link again and retry.', ar: 'لم يأتِ هذا الطلب من صفحتنا. افتح الرابط من جديد وحاول مرة أخرى.' },
  token_in_url: { en: 'The link must not be sent in the address query. Open the link exactly as it was sent to you.', ar: 'يجب ألا يُرسل الرابط ضمن عنوان الطلب. افتح الرابط كما وصلك تمامًا.' },
  too_many_attempts: { en: 'Too many attempts. Try again in an hour.', ar: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.' },
  too_many_requests: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' },
} as const satisfies Record<string, { en: string; ar: string }>;

function refuse(res: Reply, status: number, code: keyof typeof MESSAGES, reason: string | null, extra: Record<string, unknown> = {}, retryAfter?: number): never {
  if (reason) logRefusal(reason);
  if (retryAfter !== undefined) res.setHeader('Retry-After', retryAfter);
  throw new HttpException({ code, message: MESSAGES[code], ...extra, ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) }, status);
}

/**
 * The upload page, `/apply/u#<code>`: the family sends the documents that are missing, without signing in. The code comes from the fragment and
 * travels in the body only. It opens one thing: the open general documents of one household, which can be filled and never read. The same
 * protections as an invitation link: no code in the URL, our own page only, the address limit, and the limit on codes that open nothing.
 */
@ApiExcludeController()
@Controller('api/public/apply/documents')
export class UploadLinkController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(DB_TOKEN) private readonly apiDb: Kysely<DB>,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(PUBLIC_APP_ORIGIN) private readonly appOrigin: string,
  ) {}

  private async authorize(req: LinkRequest, res: Reply, token: string, limit: 'token' | 'upload'): Promise<Live> {
    noStore(res);
    if (tokenInUrl(req)) refuse(res, 400, 'token_in_url', 'token_in_url');
    if (!originOk(req.headers.origin, this.appOrigin)) refuse(res, 403, 'bad_origin', 'bad_origin');
    const ip = clientIp(req);
    const ipWait = await this.limits.hit('ip', ip);
    if (ipWait > 0) refuse(res, 429, 'too_many_requests', 'ip_rate', {}, ipWait);

    const hash = createHash('sha256').update(token, 'utf8').digest('hex');
    const link = await this.db.uploadLink(hash);
    if (link.state === 'unknown') {
      console.log(JSON.stringify({ metric: 'InvalidTokenBurst' }));
      const wait = await this.limits.hit('invalid', ip);
      if (wait > 0) refuse(res, 429, 'too_many_attempts', 'invalid_attempts', {}, wait);
      refuse(res, 404, 'link_not_valid', null);
    }
    const wait = await this.limits.hit(limit, hash);
    if (wait > 0) refuse(res, 429, 'too_many_requests', limit === 'token' ? 'token_rate' : 'upload_rate', {}, wait);
    if (link.state !== 'ok') refuse(res, link.state === 'expired' ? 410 : 409, link.state === 'expired' ? 'link_expired' : 'uploads_paused', null, { language: link.language, helpline: link.helpline });
    return link;
  }

  private ctx(link: Live): RequestCtx {
    return { userId: PUBLIC_APPLICATION_USER_ID, countryIds: [link.countryId], requestId: randomUUID() };
  }

  @Post('open')
  @Public()
  @HttpCode(200)
  async open(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(UploadLinkOpenSchema)) body: UploadLinkOpenInput): Promise<UploadLinkView> {
    const link = await this.authorize(req, res, body.token, 'token');
    return { language: link.language, helpline: link.helpline, documents: link.documents.map(({ id, name, person }) => ({ id, name, person })) };
  }

  /** A place in storage for one of the listed documents. */
  @Post('upload')
  @Public()
  @HttpCode(200)
  async upload(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(UploadLinkFileSchema)) body: UploadLinkFileInput): Promise<{ documentId: string; uploadUrl: string }> {
    const link = await this.authorize(req, res, body.token, 'upload');
    const doc = link.documents.find((d) => d.id === body.documentId);
    if (!doc) refuse(res, 409, 'upload_not_expected', null);
    return runInRequestTx(this.apiDb, this.ctx(link), () => this.documents.requestUpload(this.ctx(link), link.countryId, doc.personId, { documentTypeId: doc.documentTypeId, contentType: body.contentType, size: body.size }));
  }

  /** The file arrived: checked against storage, then the document is there. Asking twice is fine. */
  @Post('confirm')
  @Public()
  @HttpCode(200)
  async confirm(@Req() req: LinkRequest, @Res({ passthrough: true }) res: Reply, @Body(new ZodPipe(UploadLinkConfirmSchema)) body: UploadLinkConfirmInput): Promise<{ ok: true }> {
    const link = await this.authorize(req, res, body.token, 'upload');
    await runInRequestTx(this.apiDb, this.ctx(link), async (tx) => {
      const mine = (await sql`select 1 from documents where id = ${body.documentId}::uuid and household_id = ${link.householdId}::uuid and country_id = ${link.countryId}::uuid and area = 'general'
        and status in ('pending_upload', 'uploaded')`.execute(tx)).rows[0];
      if (!mine) refuse(res, 409, 'upload_not_expected', null);
      try {
        await this.documents.confirmInTx(tx, link.countryId, body.documentId);
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 409) refuse(res, 409, 'upload_not_arrived', null);
        throw e;
      }
    });
    return { ok: true };
  }
}

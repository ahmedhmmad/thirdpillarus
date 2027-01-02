import { Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import {
  PUBLIC_CONSENT_WORDING, PUBLIC_UPLOAD_HOURS, PublicDraftSchema, PublicSubmitSchema, PublicUploadConfirmSchema, PublicUploadSchema,
  type FormOverrides, type PublicConsentWording, type PublicDraft, type PublicUploadConfirmInput, type PublicUploadInput, type PublicUploadSlot,
} from '@bms/shared';
import { Public } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';
import { clientIp, type IpRequest } from './client-ip';
import { PUBLIC_APP_ORIGIN } from './public.tokens';
import { DRAFT_COOKIE, PUBLIC_CSRF_COOKIE, PUBLIC_CSRF_HEADER, clearedDraftCookie, cookieValues, csrfCookie, csrfOk, draftCookie, newCsrfToken, originOk } from './csrf';
import { DraftRefusal, DraftsService, type SubmitResult } from './drafts.service';
import { logRefusal, noStore } from './digital-id.controller';
import { PublicDb, type ApplyConfigRow, type WakalahShown } from './public-db';
import { UploadsService } from './uploads.service';
import { RateLimitService } from './rate-limit.service';
import { TURNSTILE_PORT, type TurnstilePort } from './turnstile';

type Bilingual = { en: string; ar: string };
type ApplyRequest = IpRequest & { url: string; headers: Record<string, string | string[] | undefined> };
type Reply = { setHeader(name: string, value: string | number | string[]): void };

/** What a refusal says, in both languages: the page shows the one for its language. */
const MESSAGES = {
  country_not_found: { en: 'This application link is not valid. Ask Third Pillar for the right link.', ar: 'رابط التقديم هذا غير صالح. اطلب من ثيرد بيلر الرابط الصحيح.' },
  applications_closed: { en: 'Applications are paused for now. Please try again later.', ar: 'استقبال الطلبات متوقف مؤقتًا. يرجى المحاولة لاحقًا.' },
  draft_expired: {
    en: 'Your saved answers expired after 7 days. Please start again.',
    ar: 'انتهت صلاحية إجاباتك المحفوظة بعد 7 أيام. يرجى البدء من جديد.',
  },
  human_check_unavailable: { en: 'Applications cannot be sent right now. Please try again later.', ar: 'لا يمكن إرسال الطلبات الآن. يرجى المحاولة لاحقًا.' },
  human_check_failed: { en: 'We could not confirm that you are a person. Please try again.', ar: 'تعذّر التأكد من أنك شخص حقيقي. يرجى المحاولة مرة أخرى.' },
  bad_origin: {
    en: 'This request did not come from the application page. Open the page again and retry.',
    ar: 'لم يأتِ هذا الطلب من صفحة التقديم. افتح الصفحة من جديد وحاول مرة أخرى.',
  },
  csrf_invalid: {
    en: 'This page has been open too long or was opened in another window. Reload the page and try again.',
    ar: 'بقيت هذه الصفحة مفتوحة طويلًا أو فُتحت في نافذة أخرى. أعد تحميل الصفحة وحاول مرة أخرى.',
  },
  too_many_requests: { en: 'Too many requests. Wait a minute, then try again.', ar: 'طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.' },
  too_many_attempts: { en: 'Too many attempts. Try again in an hour.', ar: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.' },
  already_submitted: { en: 'This application was already sent. To apply again, start a new application.', ar: 'تم إرسال هذا الطلب من قبل. لتقديم طلب جديد ابدأ طلبًا جديدًا.' },
  application_incomplete: { en: 'Some answers are missing. Please check the highlighted questions.', ar: 'بعض الإجابات ناقصة. يرجى مراجعة الأسئلة المحدّدة.' },
  application_invalid: { en: 'Some answers are not valid. Please check the highlighted questions.', ar: 'بعض الإجابات غير صالحة. يرجى مراجعة الأسئلة المحدّدة.' },
  invalid_id_number: { en: 'This ID number is not valid. Check it and try again.', ar: 'رقم الهوية هذا غير صالح. تحقق منه وحاول مرة أخرى.' },
  draft_too_large: { en: 'The answers are too long to save.', ar: 'الإجابات أطول من أن تُحفظ.' },
  wakalah_wording_changed: {
    en: 'The authorization text has changed since you opened this page. Read the new text, accept it, then send again. Your answers are saved.',
    ar: 'تغيّر نص الوكالة منذ أن فتحت هذه الصفحة. اقرأ النص الجديد ووافق عليه، ثم أرسل من جديد. إجاباتك محفوظة.',
  },
  upload_closed: {
    en: 'The time to send files from this page has ended. Your application was sent; our team will ask you for the files.',
    ar: 'انتهى وقت إرسال الملفات من هذه الصفحة. تم إرسال طلبك، وسيطلب منك فريقنا الملفات.',
  },
  upload_not_expected: { en: 'This application does not wait for this file.', ar: 'هذا الطلب لا ينتظر هذا الملف.' },
  upload_complete: { en: 'All the files for this question have already arrived.', ar: 'وصلت كل ملفات هذا السؤال من قبل.' },
  upload_not_arrived: { en: 'The file did not arrive in full. Send it again.', ar: 'لم يصل الملف كاملًا. أرسله مرة أخرى.' },
  form_version_unknown: {
    en: 'This form has changed since the page was opened. Reload the page and fill it in again.',
    ar: 'تغيّر هذا النموذج منذ فتح الصفحة. أعد تحميل الصفحة واملأه من جديد.',
  },
} as const satisfies Record<string, Bilingual>;

type Refusal = keyof typeof MESSAGES;

function refuse(res: Reply, status: number, code: Refusal, reason: string | null, extra: Record<string, unknown> = {}, retryAfter?: number): never {
  if (reason) logRefusal(reason);
  if (retryAfter !== undefined) res.setHeader('Retry-After', retryAfter);
  throw new HttpException({ code, message: MESSAGES[code], ...extra, ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}) }, status);
}

/** What the page is told once an application is in: its reference, and the files it still has to send. */
interface Sent { reference: string; households: number; uploads: PublicUploadSlot[] }

const CountryParam = z.string().regex(/^[A-Za-z]{2}$/);
const uuid = z.string().uuid();

/** The country's own paused message when it wrote one, else the standard text. */
const pausedText = (cfg: ApplyConfigRow): Bilingual => ({
  en: cfg.pausedMessage.en.trim() || MESSAGES.applications_closed.en,
  ar: cfg.pausedMessage.ar.trim() || MESSAGES.applications_closed.ar,
});

/** The reference a family is given: the first household of the application (staff find it by the same code). */
export const referenceOf = (householdId: string): string => `TP-${householdId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

/**
 * The public application form (design 5.7). No sign-in. Every state-changing request passes the same sequence: the address limit, a strict
 * Origin check, the double-submit CSRF pair, then the route's own limits. Drafts live on the server behind an HttpOnly cookie; the submit
 * needs a Turnstile token and is idempotent on its submit key. The database is reached through `app_public` definer functions (drafts, config)
 * and, for the submit only, the API's own pool as the "Public application" system user.
 */
@ApiExcludeController()
@Controller('api/public/apply')
export class ApplyController {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(UploadsService) private readonly uploads: UploadsService,
    @Inject(TURNSTILE_PORT) private readonly turnstile: TurnstilePort,
    @Inject(PUBLIC_APP_ORIGIN) private readonly appOrigin: string,
  ) {}

  /** The address limit of every route. Returns the viewer's address as the limits count it. */
  private async arrive(req: ApplyRequest, res: Reply): Promise<string> {
    noStore(res);
    const ip = clientIp(req);
    const wait = await this.limits.hit('apply_ip', ip);
    if (wait > 0) refuse(res, 429, 'too_many_requests', 'apply_ip_rate', {}, wait);
    return ip;
  }

  /** Origin and CSRF, for every request that changes something. */
  private guardWrite(req: ApplyRequest, res: Reply): void {
    if (!originOk(req.headers.origin, this.appOrigin)) refuse(res, 403, 'bad_origin', 'bad_origin');
    if (!csrfOk(req.headers.cookie, req.headers[PUBLIC_CSRF_HEADER])) refuse(res, 403, 'csrf_invalid', 'csrf_invalid');
  }

  private async country(res: Reply, code: string): Promise<ApplyConfigRow> {
    const parsed = CountryParam.safeParse(code);
    const cfg = parsed.success ? await this.db.applyConfig(parsed.data) : null;
    if (!cfg) refuse(res, 404, 'country_not_found', null);
    return cfg;
  }

  private draftIdOf(req: ApplyRequest): string | null {
    for (const v of cookieValues(req.headers.cookie, DRAFT_COOKIE)) if (uuid.safeParse(v).success) return v.toLowerCase(); // the same text the draft's lock is taken on
    return null;
  }

  @Get(':countryCode/config')
  @Public()
  async config(@Req() req: ApplyRequest, @Res({ passthrough: true }) res: Reply, @Param('countryCode') code: string): Promise<{
    country: { code: string; nameAr: string; nameEn: string; phoneCode: string; currency: string };
    languages: ['ar', 'en'];
    formLanguage: 'ar' | 'en';
    gazaArrival: boolean;
    displacedHousing: boolean;
    applicationsOpen: boolean;
    pausedMessage: Bilingual | null;
    helpline: string | null;
    turnstileSiteKey: string | null;
    familyEmailAllowed: boolean;
    consent: PublicConsentWording;
    wakalah: WakalahShown;
    csrfToken: string;
  }> {
    await this.arrive(req, res);
    const cfg = await this.country(res, code);
    // One CSRF value per browser: an existing cookie is kept, so two tabs of one page agree.
    const csrf = cookieValues(req.headers.cookie, PUBLIC_CSRF_COOKIE).find((v) => v.length >= 32) ?? newCsrfToken();
    res.setHeader('Set-Cookie', csrfCookie(csrf));
    return {
      country: { code: cfg.code, nameAr: cfg.nameAr, nameEn: cfg.nameEn, phoneCode: cfg.phoneCode, currency: cfg.currency },
      languages: ['ar', 'en'],
      formLanguage: cfg.formLanguage,
      gazaArrival: cfg.gazaArrival,
      displacedHousing: cfg.displacedHousing,
      applicationsOpen: cfg.applicationsOpen,
      pausedMessage: cfg.applicationsOpen ? null : pausedText(cfg),
      helpline: cfg.helpline ?? null,
      turnstileSiteKey: cfg.turnstileSiteKey,
      familyEmailAllowed: cfg.familyEmailAllowed,
      consent: PUBLIC_CONSENT_WORDING,
      wakalah: cfg.wakalah,
      csrfToken: csrf,
    };
  }

  /**
   * The saved answers behind the cookie, to resume. No cookie, or none that belongs to this country: no draft (not an error).
   * `formVersion` and `overrides` are the form the page shows: a draft's own version (not the latest; none for a draft from before form
   * versions), or for a new application the published version, which the page sends with its first save.
   */
  @Get(':countryCode/draft')
  @Public()
  async resume(@Req() req: ApplyRequest, @Res({ passthrough: true }) res: Reply, @Param('countryCode') code: string): Promise<{ draft: PublicDraft | null; savedAt?: string; formVersion: number | null; overrides: FormOverrides }> {
    await this.arrive(req, res);
    const cfg = await this.country(res, code);
    const none = async () => {
      const f = await this.db.form(cfg.code);
      return { draft: null, formVersion: f?.version ?? null, overrides: f?.overrides ?? {} };
    };
    const id = this.draftIdOf(req);
    if (!id) return none();
    const d = await this.drafts.load(id, cfg.countryId);
    if (d.state === 'ok') {
      const overrides = d.formVersion === null ? {} : (await this.db.form(cfg.code, d.formVersion))?.overrides ?? {};
      return { draft: d.answers, savedAt: d.lastSavedAt, formVersion: d.formVersion, overrides };
    }
    if (d.state === 'expired') {
      res.setHeader('Set-Cookie', clearedDraftCookie());
      refuse(res, 410, 'draft_expired', null);
    }
    res.setHeader('Set-Cookie', clearedDraftCookie());
    return none(); // gone or already sent: the page starts a new application
  }

  @Post(':countryCode/draft')
  @Public()
  @HttpCode(200)
  async save(
    @Req() req: ApplyRequest,
    @Res({ passthrough: true }) res: Reply,
    @Param('countryCode') code: string,
    @Body(new ZodPipe(PublicDraftSchema)) body: PublicDraft,
  ): Promise<{ saved: true; savedAt: string }> {
    const ip = await this.arrive(req, res);
    this.guardWrite(req, res);
    const cfg = await this.country(res, code);
    if (!cfg.applicationsOpen) refuse(res, 409, 'applications_closed', null, { message: pausedText(cfg) });

    // the version the page loaded must be one this country published (a new draft keeps it)
    if (body.formVersion !== undefined && !(await this.db.form(cfg.code, body.formVersion))) refuse(res, 400, 'form_version_unknown', null);
    const id = this.draftIdOf(req);
    if (id) {
      const wait = await this.limits.hit('draft', id);
      if (wait > 0) refuse(res, 429, 'too_many_requests', 'draft_rate', {}, wait);
    } else {
      const wait = await this.limits.hit('new_draft', ip);
      if (wait > 0) refuse(res, 429, 'too_many_requests', 'new_draft_rate', {}, wait);
    }
    let result;
    try {
      result = await this.drafts.save(id, cfg.countryId, body);
    } catch (e) {
      if (e instanceof DraftRefusal) refuse(res, e.getStatus(), e.code as Refusal, null, e.extra);
      throw e;
    }
    if (result.state === 'expired') {
      res.setHeader('Set-Cookie', clearedDraftCookie());
      refuse(res, 410, 'draft_expired', null);
    }
    if (result.state === 'submitted') refuse(res, 409, 'already_submitted', null);
    if (result.state === 'gone') {
      // a cookie for a draft that is not there (deleted after its week): the answers start a new draft
      result = await this.drafts.save(null, cfg.countryId, body);
    }
    if (result.state !== 'saved') refuse(res, 409, 'already_submitted', null);
    res.setHeader('Set-Cookie', draftCookie(result.id));
    await this.db.invitationProgress(result.id, body.step ?? 0);
    return { saved: true, savedAt: new Date().toISOString() };
  }

  @Post(':countryCode/submit')
  @Public()
  @HttpCode(200)
  async submit(
    @Req() req: ApplyRequest,
    @Res({ passthrough: true }) res: Reply,
    @Param('countryCode') code: string,
    @Body(new ZodPipe(PublicSubmitSchema)) body: z.output<typeof PublicSubmitSchema>,
  ): Promise<Sent> {
    const ip = await this.arrive(req, res);
    this.guardWrite(req, res);
    const cfg = await this.country(res, code);
    const draftId = this.draftIdOf(req);
    if (!draftId) refuse(res, 410, 'draft_expired', null);

    // A repeat of a submit that already went through (a double tap, a retry after a lost answer) answers from what it made: no second
    // human check (a Turnstile token is single use) and no second household.
    const seen = await this.drafts.load(draftId, cfg.countryId);
    if (seen.state === 'submitted' && seen.submitKey === body.submitKey) return this.done(res, draftId, await this.drafts.submit(draftId, cfg, body, () => Promise.resolve('failed')));
    if (seen.state === 'expired' || seen.state === 'gone') {
      res.setHeader('Set-Cookie', clearedDraftCookie());
      refuse(res, 410, 'draft_expired', null);
    }
    if (seen.state === 'submitted') refuse(res, 409, 'already_submitted', null);

    if (!cfg.applicationsOpen) refuse(res, 409, 'applications_closed', null, { message: pausedText(cfg) });
    const wait = await this.limits.hit('submit', ip);
    if (wait > 0) refuse(res, 429, 'too_many_requests', 'submit_rate', {}, wait);

    try {
      return this.done(res, draftId, await this.drafts.submit(draftId, cfg, body, () => this.turnstile.verify(body.turnstileToken, ip)));
    } catch (e) {
      if (e instanceof DraftRefusal) {
        if (e.code === 'draft_expired') res.setHeader('Set-Cookie', clearedDraftCookie());
        if (e.code === 'human_check_unavailable') refuse(res, 503, 'human_check_unavailable', 'human_check_unavailable');
        if (e.code === 'human_check_failed') {
          // only a failed check counts toward the address's failure limit; every other refusal leaves it alone
          const slow = await this.limits.hit('human_fail', ip);
          if (slow > 0) refuse(res, 429, 'too_many_attempts', 'human_check_burst', {}, slow);
          refuse(res, 403, 'human_check_failed', 'human_check_failed');
        }
        refuse(res, e.getStatus(), e.code as Refusal, null, e.extra);
      }
      throw e;
    }
  }

  /** The answers are in the review queue now. While files are still to come the cookie stays, for as long as they may be sent; it opens nothing else. */
  private done(res: Reply, draftId: string, r: SubmitResult): Sent {
    res.setHeader('Set-Cookie', r.uploads.length > 0 ? draftCookie(draftId, PUBLIC_UPLOAD_HOURS * 3600) : clearedDraftCookie());
    return { reference: referenceOf(r.householdIds[0]!), households: r.householdIds.length, uploads: r.uploads };
  }

  /** The same guards for both upload routes; the draft cookie names the application. */
  private async sentDraft(req: ApplyRequest, res: Reply, code: string): Promise<{ draftId: string; countryId: string }> {
    await this.arrive(req, res);
    this.guardWrite(req, res);
    const cfg = await this.country(res, code);
    const draftId = this.draftIdOf(req);
    if (!draftId) refuse(res, 410, 'upload_closed', null);
    const wait = await this.limits.hit('upload', draftId);
    if (wait > 0) refuse(res, 429, 'too_many_requests', 'upload_rate', {}, wait);
    return { draftId, countryId: cfg.countryId };
  }

  /** A link to send one promised file to. */
  @Post(':countryCode/upload')
  @Public()
  @HttpCode(200)
  async upload(
    @Req() req: ApplyRequest, @Res({ passthrough: true }) res: Reply, @Param('countryCode') code: string, @Body(new ZodPipe(PublicUploadSchema)) body: PublicUploadInput,
  ): Promise<{ documentId: string; uploadUrl: string }> {
    const { draftId, countryId } = await this.sentDraft(req, res, code);
    return this.uploads.request(draftId, countryId, body).catch((e: unknown) => refuseDraft(res, e));
  }

  /** The file arrived (checked against storage); with `last`, this browser is done with the application. */
  @Post(':countryCode/upload/confirm')
  @Public()
  @HttpCode(200)
  async confirmUpload(
    @Req() req: ApplyRequest, @Res({ passthrough: true }) res: Reply, @Param('countryCode') code: string, @Body(new ZodPipe(PublicUploadConfirmSchema)) body: PublicUploadConfirmInput,
  ): Promise<{ ok: true }> {
    const { draftId, countryId } = await this.sentDraft(req, res, code);
    await this.uploads.confirm(draftId, countryId, body).catch((e: unknown) => refuseDraft(res, e));
    if (body.last) res.setHeader('Set-Cookie', clearedDraftCookie());
    return { ok: true };
  }
}

function refuseDraft(res: Reply, e: unknown): never {
  if (e instanceof DraftRefusal) refuse(res, e.getStatus(), e.code as Refusal, null, e.extra);
  throw e;
}

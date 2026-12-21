import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { z } from 'zod';
import { PublishFormSchema, SaveFormDraftSchema, uuidSchema, type FormSettings, type FormVersion, type PublishFormInput, type SaveFormDraftInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FormSettingsService } from './form-settings.service';

/** Intake form settings of one location (country): one draft, one published version, the rest archived. Needs form_editor in that country. */
@Controller('api/form-settings/:countryId')
export class FormSettingsController {
  constructor(@Inject(FormSettingsService) private readonly forms: FormSettingsService) {}

  @Get()
  @Permission('form_editor', 'country')
  get(@Param('countryId', new ZodPipe(uuidSchema)) countryId: string, @Req() req: { ctx: RequestCtx }): Promise<FormSettings> {
    return this.forms.get(req.ctx, countryId);
  }

  /** 400 form_question_locked: a locked question made optional. 409 form_draft_changed: `updatedAt` is not the stored draft's. */
  @Put('draft')
  @Permission('form_editor', 'country')
  saveDraft(
    @Param('countryId', new ZodPipe(uuidSchema)) countryId: string,
    @Body(new ZodPipe(SaveFormDraftSchema)) body: SaveFormDraftInput,
    @Req() req: { ctx: RequestCtx },
  ): Promise<FormVersion> {
    return this.forms.saveDraft(req.ctx, countryId, body.overrides, body.updatedAt);
  }

  @Delete('draft')
  @Permission('form_editor', 'country')
  discardDraft(@Param('countryId', new ZodPipe(uuidSchema)) countryId: string, @Req() req: { ctx: RequestCtx }): Promise<{ discarded: boolean }> {
    return this.forms.discardDraft(req.ctx, countryId);
  }

  /** 400 form_no_draft; 409 form_publish_conflict when another admin publishes at the same moment. */
  @Post('publish')
  @HttpCode(200)
  @Permission('form_editor', 'country')
  publish(
    @Param('countryId', new ZodPipe(uuidSchema)) countryId: string,
    @Body(new ZodPipe(PublishFormSchema)) body: PublishFormInput,
    @Req() req: { ctx: RequestCtx },
  ): Promise<FormVersion> {
    return this.forms.publish(req.ctx, countryId, body.note);
  }

  /** Copies that version into the draft; it does not publish. */
  @Post('restore/:version')
  @HttpCode(200)
  @Permission('form_editor', 'country')
  restore(
    @Param('countryId', new ZodPipe(uuidSchema)) countryId: string,
    @Param('version', new ZodPipe(z.coerce.number().int().positive())) version: number,
    @Req() req: { ctx: RequestCtx },
  ): Promise<FormVersion> {
    return this.forms.restore(req.ctx, countryId, version);
  }
}

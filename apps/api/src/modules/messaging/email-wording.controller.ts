import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiParam, ApiResponse } from '@nestjs/swagger';
import { MESSAGE_PURPOSES, MessagePurposeSchema, uuidSchema } from '@bms/shared';
import { ApproveEmailTextSchema, EditEmailTemplateSchema, emailTextsSchema, NewEmailTemplateSchema } from '@bms/shared/src/messaging/family-email-texts';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { emailKey, EmailWordingService } from './email-wording.service';

type Req = { ctx: RequestCtx };
const str = { type: 'string' };
const text = { type: 'object', additionalProperties: str, description: 'Every field of this email: subject, heading and its paragraphs' };
const texts = { type: 'object', required: ['en', 'ar'], properties: { en: text, ar: text } };
const person = { type: 'object', nullable: true, properties: { nameEn: { ...str, nullable: true }, nameAr: { ...str, nullable: true } } };
const version = {
  type: 'object',
  required: ['id', 'purpose', 'templateId', 'version', 'texts', 'editedByName', 'editedAt', 'approvedByName', 'inUseFrom'],
  properties: {
    id: { ...str, format: 'uuid' }, purpose: { ...str, enum: [...MESSAGE_PURPOSES, 'custom'] }, templateId: { ...str, format: 'uuid', nullable: true, description: 'The email a System Admin made; null on an automatic one' },
    version: { type: 'number', nullable: true, description: 'null on the draft; version 1 is the original of an automatic email and has no row' },
    texts, editedByName: person, editedAt: { ...str, format: 'date-time' }, approvedByName: person, inUseFrom: { ...str, format: 'date-time', nullable: true },
  },
};

const template = {
  type: 'object',
  required: ['id', 'name', 'hidden', 'texts'],
  properties: { id: { ...str, format: 'uuid' }, name: str, hidden: { type: 'boolean' }, texts: { ...texts, nullable: true, description: 'The text in use; null until one is' } },
};
const KEY = { name: 'email', description: `One of the automatic emails (${MESSAGE_PURPOSES.join(', ')}), or the id of an email a System Admin made` };
const keyPipe = new ZodPipe(MessagePurposeSchema.or(uuidSchema));

/** The words of the family emails: one text for every country. Who sees messages may read them; a System Admin (`messaging_settings`) changes them. */
@Controller('api/messaging/email-texts')
export class EmailWordingController {
  constructor(@Inject(EmailWordingService) private readonly wording: EmailWordingService) {}

  @Get()
  @AnyPermission(['messages', 'messaging_settings'], 'global')
  @ApiOkResponse({ schema: { type: 'array', items: version } as object })
  list(@Req() req: Req) {
    return this.wording.list(req.ctx);
  }

  @Put(':email/draft')
  @Permission('messaging_settings', 'global')
  @ApiParam(KEY)
  @ApiBody({ schema: texts as object })
  @ApiOkResponse({ description: 'The saved draft. Families keep getting the text in use until the draft is approved.', schema: version as object })
  save(@Param('email', keyPipe) email: string, @Body() body: unknown, @Req() req: Req) {
    const key = emailKey(email);
    return this.wording.saveDraft(req.ctx, key, emailTextsSchema(key.purpose).parse(body));
  }

  @Post(':email/approve')
  @Permission('messaging_settings', 'global')
  @ApiParam(KEY)
  @ApiBody({ schema: toSchema(ApproveEmailTextSchema) })
  @ApiResponse({ status: 201, description: 'The version now in use', schema: version as object })
  @ApiResponse({ status: 409, description: 'email_text_no_draft; email_text_changed (saved again since it was read)' })
  approve(@Param('email', keyPipe) email: string, @Body(new ZodPipe(ApproveEmailTextSchema)) body: { editedAt: string }, @Req() req: Req) {
    return this.wording.approve(req.ctx, emailKey(email), body.editedAt);
  }
}

/** The emails staff send by hand, from a family's page. A System Admin makes, renames and hides them; their words are an email text like the others. */
@Controller('api/messaging/email-templates')
export class EmailTemplatesController {
  constructor(@Inject(EmailWordingService) private readonly wording: EmailWordingService) {}

  /** Who may send one may read them. */
  @Get()
  @AnyPermission(['records_edit', 'messages', 'messaging_settings'], 'global')
  @ApiOkResponse({ schema: { type: 'array', items: template } as object })
  list(@Req() req: Req) {
    return this.wording.templates(req.ctx);
  }

  @Post()
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(NewEmailTemplateSchema) })
  @ApiResponse({ status: 201, description: 'The new email, still without a text', schema: template as object })
  @ApiResponse({ status: 409, description: 'email_template_name_taken' })
  create(@Body(new ZodPipe(NewEmailTemplateSchema)) body: { name: string }, @Req() req: Req) {
    return this.wording.createTemplate(req.ctx, body.name);
  }

  @Patch(':id')
  @Permission('messaging_settings', 'global')
  @HttpCode(204)
  @ApiBody({ schema: toSchema(EditEmailTemplateSchema) })
  @ApiResponse({ status: 204, description: 'Renamed, hidden or shown again' })
  @ApiResponse({ status: 409, description: 'email_template_name_taken' })
  async edit(@Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(EditEmailTemplateSchema)) body: { name: string; hidden: boolean }, @Req() req: Req): Promise<void> {
    await this.wording.editTemplate(req.ctx, id, body);
  }
}

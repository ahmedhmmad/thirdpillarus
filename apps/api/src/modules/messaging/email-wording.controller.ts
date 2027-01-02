import { Body, Controller, Get, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiParam, ApiResponse } from '@nestjs/swagger';
import { MESSAGE_PURPOSES, MessagePurposeSchema, type MessagePurpose } from '@bms/shared';
import { ApproveEmailTextSchema, emailTextsSchema } from '@bms/shared/src/messaging/family-email-texts';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { EmailWordingService } from './email-wording.service';

type Req = { ctx: RequestCtx };
const str = { type: 'string' };
const text = { type: 'object', additionalProperties: str, description: 'Every field of this email: subject, heading and its paragraphs' };
const texts = { type: 'object', required: ['en', 'ar'], properties: { en: text, ar: text } };
const person = { type: 'object', nullable: true, properties: { nameEn: { ...str, nullable: true }, nameAr: { ...str, nullable: true } } };
const version = {
  type: 'object',
  required: ['id', 'purpose', 'version', 'texts', 'editedByName', 'editedAt', 'approvedByName', 'inUseFrom'],
  properties: {
    id: { ...str, format: 'uuid' }, purpose: { ...str, enum: [...MESSAGE_PURPOSES] },
    version: { type: 'number', nullable: true, description: 'null on the draft; version 1 is the original and has no row' },
    texts, editedByName: person, editedAt: { ...str, format: 'date-time' }, approvedByName: person, inUseFrom: { ...str, format: 'date-time', nullable: true },
  },
};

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

  @Put(':purpose/draft')
  @Permission('messaging_settings', 'global')
  @ApiParam({ name: 'purpose', enum: MESSAGE_PURPOSES })
  @ApiBody({ schema: texts as object })
  @ApiOkResponse({ description: 'The saved draft. Families keep getting the text in use until the draft is approved.', schema: version as object })
  save(@Param('purpose', new ZodPipe(MessagePurposeSchema)) purpose: MessagePurpose, @Body() body: unknown, @Req() req: Req) {
    return this.wording.saveDraft(req.ctx, purpose, emailTextsSchema(purpose).parse(body));
  }

  @Post(':purpose/approve')
  @Permission('messaging_settings', 'global')
  @ApiParam({ name: 'purpose', enum: MESSAGE_PURPOSES })
  @ApiBody({ schema: toSchema(ApproveEmailTextSchema) })
  @ApiResponse({ status: 201, description: 'The version now in use', schema: version as object })
  @ApiResponse({ status: 409, description: 'email_text_no_draft; email_text_changed (saved again since it was read)' })
  approve(@Param('purpose', new ZodPipe(MessagePurposeSchema)) purpose: MessagePurpose, @Body(new ZodPipe(ApproveEmailTextSchema)) body: { editedAt: string }, @Req() req: Req) {
    return this.wording.approve(req.ctx, purpose, body.editedAt);
  }
}

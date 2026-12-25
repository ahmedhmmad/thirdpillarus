import { Body, Controller, Get, Inject, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import {
  ApproveWakalahDraftSchema, SaveWakalahDraftSchema, WAKALAH_TEXT_FIELDS, WAKALAH_TEXT_PLACEHOLDERS,
  type ApproveWakalahDraftInput, type SaveWakalahDraftInput,
} from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { WakalahWordingService } from './wakalah-wording.service';

const str = { type: 'string' };
const nullable = (extra: object = {}) => ({ ...str, nullable: true, ...extra });
const person = { type: 'object', nullable: true, required: ['nameEn', 'nameAr'], properties: { nameEn: nullable(), nameAr: nullable() } };
const text = {
  type: 'object',
  required: [...WAKALAH_TEXT_FIELDS],
  properties: Object.fromEntries(WAKALAH_TEXT_FIELDS.map((f) => {
    const needed = WAKALAH_TEXT_PLACEHOLDERS[f];
    return [f, needed ? { ...str, description: `Must contain ${needed}` } : str];
  })),
};
const version = {
  type: 'object',
  required: ['id', 'label', 'textEn', 'textAr', 'editedBy', 'editedByName', 'editedAt', 'inUseFrom', 'approvedBy', 'approvedByName', 'approvedAt', 'reference'],
  properties: {
    id: { ...str, format: 'uuid' },
    label: nullable({ example: 'v1.0', description: 'null on the draft' }),
    textEn: text,
    textAr: text,
    editedBy: nullable({ format: 'uuid' }),
    editedByName: person,
    editedAt: { ...str, format: 'date-time' },
    inUseFrom: nullable({ format: 'date-time', description: 'null on the draft and on v0.1 (in use since the beginning)' }),
    approvedBy: nullable({ format: 'uuid' }),
    approvedByName: person,
    approvedAt: nullable({ format: 'date-time', description: 'null = nobody approved this text yet' }),
    reference: nullable({ description: 'The scholar or the fatwa' }),
  },
};
const refusal = { type: 'object', required: ['error', 'message'], properties: { error: str, message: str } };

/** The wakalah wording. One text for every country, so the permission is asked anywhere (`zakat_settings`: Sharia Reviewer, System Admin). */
@Controller('api/wakalah/wording')
export class WakalahWordingController {
  constructor(@Inject(WakalahWordingService) private readonly wording: WakalahWordingService) {}

  @Get()
  @AnyPermission(['intake', 'records_edit', 'zakat_settings'], 'global')
  @ApiOkResponse({ description: 'The version in use: the forms show it and send its label as wordingVersion', schema: version as object })
  current(@Req() req: { ctx: RequestCtx }) {
    return this.wording.current(req.ctx);
  }

  @Get('versions')
  @Permission('zakat_settings', 'global')
  @ApiOkResponse({
    description: 'The version in use, the draft (null when there is none) and every version that is or was in use, newest first',
    schema: { type: 'object', required: ['current', 'draft', 'versions'], properties: { current: version, draft: { ...version, nullable: true }, versions: { type: 'array', items: version } } } as object,
  })
  versions(@Req() req: { ctx: RequestCtx }) {
    return this.wording.history(req.ctx);
  }

  @Put('draft')
  @Permission('zakat_settings', 'global')
  @ApiBody({ schema: { type: 'object', required: ['textEn', 'textAr'], properties: { textEn: text, textAr: text } } as object })
  @ApiOkResponse({ description: 'The saved draft. The forms keep the version in use until the draft is approved.', schema: version as object })
  save(@Body(new ZodPipe(SaveWakalahDraftSchema)) body: SaveWakalahDraftInput, @Req() req: { ctx: RequestCtx }) {
    return this.wording.saveDraft(req.ctx, body);
  }

  @Post('approve')
  @Permission('zakat_settings', 'global')
  @ApiBody({
    schema: {
      type: 'object', required: ['reference', 'editedAt'],
      properties: { reference: { ...str, description: 'The scholar or the fatwa' }, editedAt: { ...str, format: 'date-time', description: 'editedAt of the draft that was read' } },
    },
  })
  @ApiResponse({ status: 201, description: 'The version now in use', schema: version as object })
  @ApiResponse({ status: 409, description: 'wakalah_no_draft; wakalah_draft_changed (saved again since it was read)', schema: refusal as object })
  approve(@Body(new ZodPipe(ApproveWakalahDraftSchema)) body: ApproveWakalahDraftInput, @Req() req: { ctx: RequestCtx }) {
    return this.wording.approve(req.ctx, body);
  }
}

import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import {
  BulkInvitationsSchema, CancelInvitationSchema, CheckInvitationsSchema, INVITATION_STATUSES, InvitationInputSchema, PageQuerySchema, ResendInvitationSchema, uuidSchema,
  type BulkInvitationsInput, type InvitationInput, type InvitationRowProblem, type InvitationStatus, type Page, type ResendInvitationInput,
} from '@bms/shared';
import { z } from 'zod';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { InvitationsService, type InvitationRow, type RowCheck } from './invitations.service';

const uuidParam = new ZodPipe(uuidSchema);
const ListQuery = PageQuerySchema.extend({ status: z.enum(INVITATION_STATUSES).optional(), q: z.string().trim().max(100).optional() });

/** Invitations (the `invitations` permission, one country: x-country-id). Intake Only sees and acts on their own. */
@Controller('api/invitations')
export class InvitationsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  @Get()
  @Permission('invitations', 'country')
  @ApiQuery({ name: 'status', required: false, enum: [...INVITATION_STATUSES] })
  @ApiQuery({ name: 'q', required: false, description: 'Name, phone or email' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<Page<InvitationRow>> {
    const { status, q: term, ...page } = q;
    return this.invitations.list(req.ctx, c.toLowerCase(), { status: status as InvitationStatus | undefined, q: term }, page);
  }

  /** Declared before the `:id` routes. */
  @Get('counts')
  @Permission('invitations', 'country')
  counts(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<Record<string, number>> {
    return this.invitations.counts(req.ctx, c.toLowerCase());
  }

  @Post()
  @Permission('invitations', 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(InvitationInputSchema) })
  create(@Body(new ZodPipe(InvitationInputSchema)) body: InvitationInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ id: string; status: InvitationStatus }> {
    return this.invitations.create(req.ctx, c.toLowerCase(), body);
  }

  /** Validates a batch without writing: one entry per row, in order. */
  @Post('check')
  @Permission('invitations', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(CheckInvitationsSchema) })
  check(@Body(new ZodPipe(CheckInvitationsSchema)) body: BulkInvitationsInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<RowCheck[]> {
    return this.invitations.check(req.ctx, c.toLowerCase(), body.rows);
  }

  @Post('bulk')
  @Permission('invitations', 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(BulkInvitationsSchema) })
  bulk(@Body(new ZodPipe(BulkInvitationsSchema)) body: BulkInvitationsInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ accepted: number; refused: Array<{ row: number; reason: InvitationRowProblem }>; batchId: string }> {
    return this.invitations.bulk(req.ctx, c.toLowerCase(), body.rows, randomUUID());
  }

  @Post(':id/resend')
  @Permission('invitations', 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(ResendInvitationSchema) })
  resend(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ResendInvitationSchema)) body: ResendInvitationInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ id: string; status: InvitationStatus }> {
    return this.invitations.resend(req.ctx, c.toLowerCase(), id, body);
  }

  @Post(':id/cancel')
  @Permission('invitations', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(CancelInvitationSchema) })
  async cancel(@Param('id', uuidParam) id: string, @Body(new ZodPipe(CancelInvitationSchema)) body: { reason: string }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ ok: true }> {
    await this.invitations.cancel(req.ctx, c.toLowerCase(), id, body.reason);
    return { ok: true };
  }

  /** "Copy link": the valid link, opened from its sealed copy. A POST because it is audited and must never be cached. */
  @Post(':id/link')
  @Permission('invitations', 'country')
  @HttpCode(200)
  link(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }, @Res({ passthrough: true }) res: { setHeader(n: string, v: string): void }): Promise<{ link: string; expiresAt: string }> {
    res.setHeader('Cache-Control', 'no-store');
    return this.invitations.copyLink(req.ctx, c.toLowerCase(), id);
  }
}

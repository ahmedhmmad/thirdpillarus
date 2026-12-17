import { Body, Controller, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { SyncBatchSchema, SyncResultSchema, type SyncResult } from '@bms/shared';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FieldClientGuard, FieldMode } from './field-client.guard';
import { field } from './field.openapi';
import { SyncEnvelopeSchema, SyncService, type SyncEnvelope } from './sync.service';

/**
 * A phone's queue of handovers and scan denials. A revoked, wiping or outdated phone still reaches it (the guard only records its
 * state), so what it holds can be emptied before it is wiped. The body is checked here only as far as every item has the id it is
 * answered by; each item is then read and refused on its own, so one that cannot be accepted never fails the batch.
 */
@Controller('api')
@UseGuards(FieldClientGuard) // every /api/field route
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Post('field/sync') @Authenticated() @FieldMode('passthrough')
  @field({
    implemented: true, body: SyncBatchSchema, ok: SyncResultSchema, status: 201,
    refusals: { 403: 'device_not_registered (the phone of the batch is unknown); queue_owner_only, held_trust_online_only, receipt_required and the 3b refusals per item, in the result' },
  })
  post(@Body(new ZodPipe(SyncEnvelopeSchema)) body: SyncEnvelope, @Req() req: { ctx: RequestCtx }): Promise<SyncResult> {
    return this.sync.sync(req.ctx, body);
  }
}

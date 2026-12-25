import { Body, Controller, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { QueueAccess } from '../auth/session.guard';
import { SyncBatchSchema, SyncResultSchema, type SyncResult } from '@bms/shared';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FieldClientGuard, FieldMode } from './field-client.guard';
import { field } from './field.openapi';
import { FieldError, queueSigninDenied } from './field.errors';
import { SyncEnvelopeSchema, syncItemId, SyncService, type SyncEnvelope } from './sync.service';

/**
 * A phone's queue of handovers, scan denials and family registrations. A revoked, wiping or outdated phone still reaches it (the guard only records its
 * state), so what it holds can be emptied before it is wiped. The body is checked here only as far as every item has the id it is
 * answered by; each item is then read and refused on its own, so one that cannot be accepted never fails the batch.
 */
@Controller('api')
@UseGuards(FieldClientGuard) // every /api/field route
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Post('field/sync') @Authenticated() @FieldMode('queue') @QueueAccess('sync')
  @field({
    implemented: true, body: SyncBatchSchema, ok: SyncResultSchema, status: 201,
    refusals: { 403: 'device_not_registered (the phone of the batch is unknown), queue_signin_denied; hub_not_registered, relay_not_verified, held_trust_online_only and the 3b refusals per item, in the result. A registration (intake) answers intake_answers_invalid, intake_evidence_missing, intake_kit_unknown, wakalah_wording_changed, form_version_unknown, consent_missing, invalid_id_number, invalid_document_type, permission_denied or sync_item_invalid. An item the server failed on answers retry (sync_item_failed): nothing of it was saved, and it is sent again' },
  })
  async post(@Body(new ZodPipe(SyncEnvelopeSchema)) body: SyncEnvelope, @Req() req: { ctx: RequestCtx; device?: { id: string }; queueItems?: string[]; sessionSpent?: boolean; lockedCountryIds?: string[] }): Promise<SyncResult> {
    if (body.deviceId !== req.device?.id) {
      throw new FieldError('device_not_registered', 'Send these saved items from the phone that recorded them. Sign in on that phone first.');
    }
    const scope = req.queueItems;
    if (scope && body.items.some((i) => i.type === 'hub_collection' || !scope.includes(syncItemId(i)))) throw queueSigninDenied();
    const result = await this.sync.sync(req.ctx, body, req.lockedCountryIds !== undefined);
    if (scope || req.sessionSpent) {
      // Refusals can normally include a name or location. A recovery session, or one that is over, sees no such detail.
      for (const item of result.items) if (item.status === 'rejected') item.params = {};
    }
    return result;
  }
}

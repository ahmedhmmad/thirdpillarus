import { Body, Controller, Delete, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import {
  CollectionInputObject, CollectionInputSchema, DISTRIBUTION_DENY_REASONS, MarkInputSchema, OverrideAddObject, OverrideAddSchema, OverrideCollectionSchema, OverrideDuplicateObject, OverrideDuplicateSchema,
  refineOverrideAdd, uuidSchema,
  type CollectionInput, type MarkInput, type OverrideAddInput, type OverrideDuplicateInput,
} from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { toSchema } from './distributions.openapi';
import { CollectionsService, type Caller, type CollectionView } from './collections.service';
import type { RecipientRow } from './recipients.service';
import type { AssistanceEventView } from '../money/assistance.service';

// The shared schemas say what the API contract is (they are the OpenAPI bodies). These accept the one field that has its own
// refusal code (identityChecked, a reason) when it is missing, so the answer is `identity_not_checked` or
// `deny_reason_required` with its params, not a generic validation error. The service refuses before anything is written.
const identity = { identityChecked: z.boolean().optional() };
const LenientCollection = CollectionInputObject.extend(identity);
const LenientDuplicate = OverrideDuplicateObject.extend(identity);
const LenientMark = z.object({
  recipientId: uuidSchema, status: z.enum(['denied', 'absent']), reason: z.enum(DISTRIBUTION_DENY_REASONS).optional(), note: z.string().trim().min(1).max(500).optional(),
});
const LenientOverrideAdd = OverrideAddObject.extend({ collection: OverrideCollectionSchema.extend(identity).optional() }).superRefine(refineOverrideAdd);
const uuidParam = new ZodPipe(uuidSchema);

/** The country is the x-country-id header, checked by the permission guard. The collection UUID is the idempotency key. */
@Controller('api')
export class CollectionsController {
  constructor(
    @Inject(CollectionsService) private readonly collections: CollectionsService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  private async caller(req: { ctx: RequestCtx }, country: string): Promise<Caller> {
    return { lead: await this.perms.can(req.ctx.userId, country, 'approve_overrides') };
  }

  @Post('distributions/:id/collections')
  @Permission('distributions', 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(CollectionInputSchema) })
  async record(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(LenientCollection)) body: unknown, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<{ collection: CollectionView; events: AssistanceEventView[]; replay: boolean }> {
    const country = c.toLowerCase();
    return this.collections.record(req.ctx, country, id, body as CollectionInput, await this.caller(req, country));
  }

  @Post('distributions/:id/marks')
  @Permission('distributions', 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(MarkInputSchema) })
  async mark(@Param('id', uuidParam) id: string, @Body(new ZodPipe(LenientMark)) body: unknown, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<RecipientRow> {
    const country = c.toLowerCase();
    return this.collections.mark(req.ctx, country, id, body as MarkInput, await this.caller(req, country));
  }

  @Delete('distributions/:id/marks/:recipientId')
  @Permission('distributions', 'country')
  @HttpCode(200)
  async undoMark(@Param('id', uuidParam) id: string, @Param('recipientId', uuidParam) recipientId: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<RecipientRow> {
    const country = c.toLowerCase();
    return this.collections.undoMark(req.ctx, country, id, recipientId, await this.caller(req, country));
  }

  @Post('distributions/:id/overrides/add')
  @Permission('distributions', 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(OverrideAddSchema) })
  async overrideAdd(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(LenientOverrideAdd)) body: unknown, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<{ recipient: RecipientRow; collection?: CollectionView }> {
    const country = c.toLowerCase();
    return this.collections.overrideAdd(req.ctx, country, id, body as OverrideAddInput, await this.caller(req, country));
  }

  /** Open to `distributions` holders so that anyone else is told why (`override_needs_lead`); only `approve_overrides` holders can record it. */
  @Post('distributions/:id/overrides/duplicate')
  @Permission('distributions', 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(OverrideDuplicateSchema) })
  async overrideDuplicate(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(LenientDuplicate)) body: unknown, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<CollectionView> {
    const country = c.toLowerCase();
    return this.collections.overrideDuplicate(req.ctx, country, id, body as OverrideDuplicateInput, await this.caller(req, country));
  }
}

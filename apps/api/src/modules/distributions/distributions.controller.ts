import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  AddRecipientsSchema, RecipientAmountSchema, type RecipientAmountInput, CreateDistributionSchema, DISTRIBUTION_STATUSES, FundingSchema, PageQuerySchema, StationSchema, EmergencyEditSchema, UpdateDistributionSchema, uuidSchema,
  RECIPIENT_STATUSES, type AddRecipientsInput, type CreateDistributionInput, type FundingInput, type Page, type StationInput, type EmergencyEditInput, type UpdateDistributionInput,
} from '@bms/shared';
import { z } from 'zod';
import { Idempotent, AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { ATTACHMENT_KINDS, type AttachmentKind } from './collection-files';
import { toSchema } from './distributions.openapi';
import { DistributionsService, type DistributionRow, type DistributionView, type FundingView, type HouseholdDistributionView, type StaffView, type StationView } from './distributions.service';
import { RecipientsService, type AddResult, type RecipientRow } from './recipients.service';

const ListQuery = PageQuerySchema.extend({
  status: z.enum(DISTRIBUTION_STATUSES).optional(),
  q: z.string().trim().min(1).max(200).optional(),
});
const RecipientsQuery = PageQuerySchema.extend({
  status: z.enum(RECIPIENT_STATUSES).optional(),
  stationId: uuidSchema.optional(),
  q: z.string().trim().min(1).max(200).optional(),
});
const AssignSchema = z.object({ recipientIds: z.array(uuidSchema).min(1).max(200), stationId: uuidSchema });
const uuidParam = new ZodPipe(uuidSchema);
const kindParam = new ZodPipe(z.enum(ATTACHMENT_KINDS));
const country = (h: string) => h.toLowerCase();

/** The country is the x-country-id header, checked by the permission guard; a distribution of another country answers 404. */
@Controller('api')
export class DistributionsController {
  constructor(
    @Inject(DistributionsService) private readonly distributions: DistributionsService,
    @Inject(RecipientsService) private readonly recipients: RecipientsService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get('distributions')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  @ApiQuery({ name: 'status', required: false, enum: [...DISTRIBUTION_STATUSES] })
  @ApiQuery({ name: 'q', required: false, description: 'Words of the title or the reference' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<Page<DistributionRow>> {
    return this.distributions.list(req.ctx, country(c), q);
  }

  @Post('distributions')
  @Permission('distributions', 'country')
  @Idempotent()
  @ApiBody({ schema: toSchema(CreateDistributionSchema) })
  create(@Body(new ZodPipe(CreateDistributionSchema)) body: CreateDistributionInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<DistributionView> {
    return this.distributions.create(req.ctx, country(c), body);
  }

  @Get('households/:id/distributions')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  @ApiOkResponse({
    description: 'The distributions the household is a recipient of (not removed; pending, scheduled or closed), newest date first, at most 50. Log assistance offers the ones that can take a collection now.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'refCode', 'title', 'status', 'date', 'lateUntil', 'programId', 'programNameAr', 'programNameEn', 'currency', 'unit', 'fundRule', 'recipient', 'collectionId', 'items', 'files'],
        properties: {
          id: { type: 'string', format: 'uuid' }, refCode: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' }, date: { type: 'string', format: 'date' },
          lateUntil: { type: 'string', format: 'date', nullable: true }, programId: { type: 'string', format: 'uuid' }, programNameAr: { type: 'string' }, programNameEn: { type: 'string' },
          currency: { type: 'string' }, unit: { type: 'string', enum: ['household', 'person'] }, fundRule: { type: 'string', enum: ['zakat_and_sadaqah', 'zakat_only', 'sadaqah_only'] },
          recipient: {
            type: 'object', required: ['id', 'personId', 'status'],
            properties: { id: { type: 'string', format: 'uuid' }, personId: { type: 'string', format: 'uuid', nullable: true }, status: { type: 'string' } },
          },
          collectionId: { type: 'string', format: 'uuid', nullable: true, description: 'The handover recorded for this recipient (records holders only; null before it).' },
          files: {
            type: 'object', description: 'Records holders only, once uploaded: five-minute links to the handover signature and thumbprint photo, and which photos or documents were added to it (each is opened by GET /api/distributions/{id}/collections/{collectionId}/files/{kind}).',
            properties: { signature: { type: 'string' }, thumbprint: { type: 'string' }, attachments: { type: 'array', items: { type: 'string', enum: [...ATTACHMENT_KINDS] } } },
          },
          items: {
            type: 'array',
            items: {
              type: 'object', required: ['id', 'kind', 'money', 'item', 'quantity'],
              properties: {
                id: { type: 'string', format: 'uuid' }, kind: { type: 'string' },
                money: { type: 'object', required: ['amount', 'currency'], properties: { amount: { type: 'string', example: '100.00' }, currency: { type: 'string' } } },
                item: { type: 'string', nullable: true }, quantity: { type: 'integer', nullable: true },
              },
            },
          },
        },
      },
    },
  })
  async forHousehold(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<HouseholdDistributionView[]> {
    return this.distributions.forHousehold(req.ctx, country(c), id, await this.perms.can(req.ctx.userId, country(c), 'records'));
  }

  @Get('distributions/staff')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' } } } }, description: 'Active staff who hold the distributions permission in the country, by role or given to them alone: id and display name only, for the assigned-staff list of a distribution. Any distribution may have assigned staff; one paid from held zakat needs at least one.' })
  staff(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<StaffView[]> {
    return this.distributions.staff(req.ctx, country(c));
  }

  @Get('distributions/:id')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<DistributionView> {
    return this.distributions.get(req.ctx, country(c), id);
  }

  @Get('distributions/:id/collections/:collectionId/files/:kind')
  @Permission('records', 'country')
  @ApiParam({ name: 'kind', enum: [...ATTACHMENT_KINDS] })
  @ApiOkResponse({ description: 'A five-minute link to the family photo or document taken at the handover. Each call writes a document_view audit entry.', schema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } } })
  @ApiNotFoundResponse({ description: 'collection_file_not_found: none was taken, or it has not reached the server yet' })
  collectionFile(
    @Param('id', uuidParam) id: string, @Param('collectionId', uuidParam) collectionId: string, @Param('kind', kindParam) kind: AttachmentKind,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<{ url: string }> {
    return this.distributions.collectionFileUrl(req.ctx, country(c), id, collectionId, kind);
  }

  @Patch('distributions/:id')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(UpdateDistributionSchema) })
  update(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(UpdateDistributionSchema)) body: UpdateDistributionInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<DistributionView> {
    return this.distributions.update(req.ctx, country(c), id, body);
  }

  /** On the day itself, when the PATCH above takes only the staff list: a Country Manager or System Admin, with a reason. */
  @Post('distributions/:id/emergency-edit')
  @Permission('approve_overrides', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(EmergencyEditSchema) })
  emergencyEdit(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(EmergencyEditSchema)) body: EmergencyEditInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<DistributionView> {
    return this.distributions.emergencyEdit(req.ctx, country(c), id, body);
  }

  @Put('distributions/:id/funding')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(FundingSchema) })
  @HttpCode(200)
  setFunding(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(FundingSchema)) body: FundingInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<FundingView[]> {
    return this.distributions.setFunding(req.ctx, country(c), id, body);
  }

  @Post('distributions/:id/stations')
  @Permission('distributions', 'country')
  @Idempotent()
  @ApiBody({ schema: toSchema(StationSchema) })
  addStation(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(StationSchema)) body: StationInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<StationView> {
    return this.distributions.addStation(req.ctx, country(c), id, body.name);
  }

  @Get('distributions/:id/recipients')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  @ApiQuery({ name: 'status', required: false, enum: [...RECIPIENT_STATUSES], description: 'Default: everyone except removed' })
  @ApiQuery({ name: 'stationId', required: false })
  @ApiQuery({ name: 'q', required: false, description: 'Words of the name or the household reference' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  async listRecipients(
    @Param('id', uuidParam) id: string, @Query(new ZodPipe(RecipientsQuery)) q: z.output<typeof RecipientsQuery>,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<Page<RecipientRow>> {
    return this.recipients.list(req.ctx, country(c), id, q, await this.perms.can(req.ctx.userId, country(c), 'records'));
  }

  @Post('distributions/:id/recipients')
  @Permission('distributions', 'country')
  @Idempotent()
  @ApiBody({ schema: toSchema(AddRecipientsSchema) })
  addRecipients(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(AddRecipientsSchema)) body: AddRecipientsInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<AddResult> {
    return this.recipients.add(req.ctx, country(c), id, body.ids, body.amounts);
  }

  @Post('distributions/:id/recipients/station')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(AssignSchema) })
  assignStation(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(AssignSchema)) body: z.output<typeof AssignSchema>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<void> {
    return this.recipients.assignStation(req.ctx, country(c), id, body.recipientIds, body.stationId);
  }

  /** One family's own cash amount, while the distribution is pending and no phone has its list. */
  @Put('distributions/:id/recipients/:rid/amount')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(RecipientAmountSchema) })
  setAmount(
    @Param('id', uuidParam) id: string, @Param('rid', uuidParam) rid: string, @Body(new ZodPipe(RecipientAmountSchema)) body: RecipientAmountInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<RecipientRow> {
    return this.recipients.setAmount(req.ctx, country(c), id, rid, body.amount);
  }

  @Delete('distributions/:id/recipients/:rid')
  @Permission('distributions', 'country')
  removeRecipient(
    @Param('id', uuidParam) id: string, @Param('rid', uuidParam) rid: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<void> {
    return this.recipients.remove(req.ctx, country(c), id, rid);
  }
}

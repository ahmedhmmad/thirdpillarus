import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import {
  AddRecipientsSchema, CreateDistributionSchema, DISTRIBUTION_STATUSES, FundingSchema, PageQuerySchema, StationSchema, UpdateDistributionSchema, uuidSchema,
  RECIPIENT_STATUSES, type AddRecipientsInput, type CreateDistributionInput, type FundingInput, type Page, type StationInput, type UpdateDistributionInput,
} from '@bms/shared';
import { z } from 'zod';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from './distributions.openapi';
import { DistributionsService, type DistributionRow, type DistributionView, type FundingView, type StaffView, type StationView } from './distributions.service';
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
const country = (h: string) => h.toLowerCase();

/** The country is the x-country-id header, checked by the permission guard; a distribution of another country answers 404. */
@Controller('api')
export class DistributionsController {
  constructor(
    @Inject(DistributionsService) private readonly distributions: DistributionsService,
    @Inject(RecipientsService) private readonly recipients: RecipientsService,
  ) {}

  @Get('distributions')
  @Permission('distributions', 'country')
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

  @Get('distributions/staff')
  @Permission('distributions', 'country')
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' } } } }, description: 'Staff of the country whose role holds the distributions permission: id and display name only, for the assigned-staff list of a held-trust distribution.' })
  staff(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<StaffView[]> {
    return this.distributions.staff(req.ctx, country(c));
  }

  @Get('distributions/:id')
  @Permission('distributions', 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<DistributionView> {
    return this.distributions.get(req.ctx, country(c), id);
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
  @Permission('distributions', 'country')
  @ApiQuery({ name: 'status', required: false, enum: [...RECIPIENT_STATUSES], description: 'Default: everyone except removed' })
  @ApiQuery({ name: 'stationId', required: false })
  @ApiQuery({ name: 'q', required: false, description: 'Words of the name or the household reference' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  listRecipients(
    @Param('id', uuidParam) id: string, @Query(new ZodPipe(RecipientsQuery)) q: z.output<typeof RecipientsQuery>,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<Page<RecipientRow>> {
    return this.recipients.list(req.ctx, country(c), id, q);
  }

  @Post('distributions/:id/recipients')
  @Permission('distributions', 'country')
  @Idempotent()
  @ApiBody({ schema: toSchema(AddRecipientsSchema) })
  addRecipients(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(AddRecipientsSchema)) body: AddRecipientsInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<AddResult> {
    return this.recipients.add(req.ctx, country(c), id, body.ids);
  }

  @Post('distributions/:id/recipients/station')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(AssignSchema) })
  assignStation(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(AssignSchema)) body: z.output<typeof AssignSchema>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<void> {
    return this.recipients.assignStation(req.ctx, country(c), id, body.recipientIds, body.stationId);
  }

  @Delete('distributions/:id/recipients/:rid')
  @Permission('distributions', 'country')
  removeRecipient(
    @Param('id', uuidParam) id: string, @Param('rid', uuidParam) rid: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<void> {
    return this.recipients.remove(req.ctx, country(c), id, rid);
  }
}

import { Body, Controller, Delete, Get, Headers, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CreateOutsideAidSchema, UpdateOutsideAidSchema, uuidSchema, type CreateOutsideAidInput, type UpdateOutsideAidInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { OutsideAidService } from './outside-aid.service';

const uuidParam = new ZodPipe(uuidSchema);

class OutsideAidDoc {
  @ApiProperty({ type: String }) organisation!: string;
  @ApiProperty({ type: String, description: 'What kind of aid, in the staff member\'s words' }) aidType!: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: '150.00', description: 'Given together with currency' }) amount?: string | null;
  @ApiPropertyOptional({ enum: ['USD', 'EGP', 'ILS', 'JOD'], nullable: true }) currency?: string | null;
  @ApiProperty({ type: String, example: '2026-01-31' }) fromDate!: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: '2026-06-30', description: 'Not before fromDate, else 400 outside_aid_dates' }) toDate?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) note?: string | null;
}

/** The country comes from x-country-id (checked by the permission guard); another country's household answers 404. */
@Controller('api')
export class OutsideAidController {
  constructor(@Inject(OutsideAidService) private readonly aid: OutsideAidService) {}

  @Get('households/:id/outside-aid')
  @Permission('records', 'country')
  list(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.aid.list(req.ctx, countryId, id);
  }

  @Post('households/:id/outside-aid')
  @Permission('records_edit', 'country')
  @ApiBody({ type: OutsideAidDoc })
  create(@Param('id', uuidParam) id: string, @Body(new ZodPipe(CreateOutsideAidSchema)) body: CreateOutsideAidInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.aid.create(req.ctx, countryId, id, body);
  }

  @Patch('households/:id/outside-aid/:entryId')
  @Permission('records_edit', 'country')
  @ApiBody({ type: OutsideAidDoc })
  update(@Param('id', uuidParam) id: string, @Param('entryId', uuidParam) entryId: string, @Body(new ZodPipe(UpdateOutsideAidSchema)) body: UpdateOutsideAidInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.aid.update(req.ctx, countryId, id, entryId, body);
  }

  @Delete('households/:id/outside-aid/:entryId')
  @Permission('records_edit', 'country')
  remove(@Param('id', uuidParam) id: string, @Param('entryId', uuidParam) entryId: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.aid.remove(req.ctx, countryId, id, entryId);
  }
}

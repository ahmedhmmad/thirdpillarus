import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ERASURE_REASONS, RequestErasureSchema, uuidSchema, type RequestErasureInput } from '@bms/shared';
import { AllPermissions } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ErasureService } from './erasure.service';

const uuidParam = new ZodPipe(uuidSchema);

class RequestErasureDoc {
  @ApiProperty({ enum: ERASURE_REASONS, description: 'request: the family asked for it; left: it left the program' }) reason!: string;
  @ApiPropertyOptional({ type: String, description: 'The family\'s reference code, typed by hand. Required when it has one; a wrong one: 422 erasure_ref_mismatch' }) refCode?: string;
}

/** Both permissions together are what the Country Manager holds and nobody else does by default (0117). The database checks it again. */
const COUNTRY_MANAGER = ['approve_applications', 'records_edit'] as ['approve_applications', 'records_edit'];

@Controller('api')
export class ErasureController {
  constructor(@Inject(ErasureService) private readonly erasures: ErasureService) {}

  @Post('households/:id/erasure')
  @AllPermissions(COUNTRY_MANAGER, 'country')
  @ApiBody({ type: RequestErasureDoc })
  request(@Param('id', uuidParam) id: string, @Body(new ZodPipe(RequestErasureSchema)) body: RequestErasureInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.erasures.request(req.ctx, countryId, id, body);
  }

  @Post('erasures/:id/cancel')
  @HttpCode(200)
  @AllPermissions(COUNTRY_MANAGER, 'country')
  cancel(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.erasures.cancel(req.ctx, countryId, id);
  }
}

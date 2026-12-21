import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FIT_DECISIONS, NOT_NOW_REASONS, SaveProgramFitSchema, uuidSchema, type SaveProgramFitInput } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { statementLang } from '../money/ledger.controller';
import { ProgramFitService } from './program-fit.service';

const uuidParam = new ZodPipe(uuidSchema);

class FitExtraDoc {
  @ApiProperty({ type: String, description: 'What the cash is for' }) purpose!: string;
  @ApiProperty({ type: String, example: '150.00', description: 'Amount requested, in local currency' }) amount!: string;
}
class FitDecisionDoc {
  @ApiProperty({ type: String, format: 'uuid' }) programId!: string;
  @ApiProperty({ enum: FIT_DECISIONS }) decision!: string;
  @ApiPropertyOptional({ enum: NOT_NOW_REASONS, description: 'Required for not_now' }) reason?: string;
  @ApiPropertyOptional({ type: String, description: 'Required when the reason is other' }) reasonText?: string;
  @ApiPropertyOptional({ type: FitExtraDoc, description: 'General Cash on confirm, else 400 program_fit_cash_details' }) extra?: FitExtraDoc;
  @ApiPropertyOptional({ type: [String], description: 'Orphan Sponsorship on confirm: children under 18 with the Orphan tag, else 400 program_fit_children' }) childPersonIds?: string[];
}
class SaveProgramFitDoc {
  @ApiProperty({ type: [FitDecisionDoc] }) decisions!: FitDecisionDoc[];
}

/** Step 2 of 3 after intake. The country comes from x-country-id; another country's household answers 404. */
@Controller('api')
export class ProgramFitController {
  constructor(@Inject(ProgramFitService) private readonly fit: ProgramFitService) {}

  /** Intake staff (intake) fill it in; reviewers (records) read it before approving. */
  @Get('households/:id/program-fit')
  @AnyPermission(['records', 'intake'], 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.fit.get(req.ctx, countryId, id);
  }

  @Put('households/:id/program-fit')
  @Permission('intake', 'country')
  @ApiBody({ type: SaveProgramFitDoc })
  save(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SaveProgramFitSchema)) body: SaveProgramFitInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.fit.save(req.ctx, countryId, id, body);
  }

  /** 400 program_fit_incomplete until every suggested program has a decision. */
  @Post('households/:id/program-fit/submit')
  @HttpCode(200)
  @Permission('intake', 'country')
  submit(
    @Param('id', uuidParam) id: string,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.fit.submit(req.ctx, countryId, id, statementLang(acceptLanguage));
  }
}

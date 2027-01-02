import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import { FIT_DECISIONS, NOT_NOW_REASONS, PageQuerySchema, SaveProgramFitSchema, uuidSchema, type PageQuery, type ProgramBacklog, type SaveProgramFitInput } from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { statementLang } from '../money/ledger.controller';
import { ProgramBacklogService } from './program-backlog.service';
import { ProgramFitService } from './program-fit.service';

const uuidParam = new ZodPipe(uuidSchema);
// The cursor carries a timestamp, so it can be longer than the plain id cursor.
const BacklogQuerySchema = PageQuerySchema.extend({ program: uuidSchema.optional(), cursor: z.string().min(1).max(2048).optional() });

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
  @ApiPropertyOptional({ type: [String], description: 'On confirm, when the program asks: children under 18 with the Orphan tag (else 400 program_fit_children), or any living member for a program open to them (else 400 program_fit_any_member)' }) childPersonIds?: string[];
}
class SaveProgramFitDoc {
  @ApiProperty({ type: [FitDecisionDoc] }) decisions!: FitDecisionDoc[];
}

/** Step 2 of 3 after intake. The country comes from x-country-id; another country's household answers 404. */
@Controller('api')
export class ProgramFitController {
  constructor(
    @Inject(ProgramFitService) private readonly fit: ProgramFitService,
    @Inject(ProgramBacklogService) private readonly backlog: ProgramBacklogService,
  ) {}

  /** Approved families of x-country-id that match a program they are not in, oldest first. Recorded every night; nobody is notified. */
  @Get('program-backlog')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'program', required: false, description: 'Only families that match this program' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ description: 'ProgramBacklog: the families with every program they match, how many families there are without the filter, and how many per program' })
  families(@Query(new ZodPipe(BacklogQuerySchema)) q: PageQuery & { program?: string; cursor?: string }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<ProgramBacklog> {
    return this.backlog.list(req.ctx, countryId.toLowerCase(), q.program, q);
  }

  /** Intake staff (intake) fill it in; reviewers (records) read it before approving. */
  @Get('households/:id/program-fit')
  @AnyPermission(['records', 'intake'], 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.fit.get(req.ctx, countryId, id);
  }

  /** An approved family: only the programs it matches (`decidable`: Confirm puts one forward in Needs review) and the details of an open suggestion. */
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

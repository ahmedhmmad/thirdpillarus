import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  AttachProgramCountrySchema, CreateProgramSchema, PatchProgramSchema, ProgramMembersQuerySchema, ProgramRulesBodySchema, TestProgramRulesSchema, uuidSchema,
  type AttachProgramCountryInput, type ProgramRules, type ProgramRulesBody, type RuleTestResult, type TestProgramRulesInput, type CreateProgramInput, type Page, type PageQuery, type PatchProgramInput, type ProgramActiveCounts, type ProgramMembersQuery, type ProgramMembersView,
} from '@bms/shared';
import { pageQueryPipe } from '../../platform/pagination';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { statementLang } from '../money/ledger.controller';
import { ProgramsService, type ProgramRow } from './programs.service';
import { TagsService } from './tags.service';

class CreateProgramDoc {
  @ApiProperty({ type: String, example: 'food_baskets' }) code!: string;
  @ApiProperty({ type: String }) nameAr!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiPropertyOptional({ type: Boolean, default: true }) active?: boolean;
  @ApiPropertyOptional({ type: Boolean, default: false, description: 'One-time aid: listed in One-off mode, no enrollment needed' }) oneOff?: boolean;
}
class PatchProgramDoc {
  @ApiPropertyOptional({ type: Boolean, description: 'true: a one-time program; false: monthly' }) oneOff?: boolean;
  @ApiPropertyOptional({ type: Boolean, description: 'Program fit: on Confirm, choose which orphan children to put forward' }) chooseChildren?: boolean;
  @ApiPropertyOptional({ type: Boolean, description: 'Program fit: on Confirm, ask what the cash is for and the amount requested' }) extraCashDetails?: boolean;
}
class ProgramDoc {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) nameAr!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiProperty({ type: Boolean }) active!: boolean;
  @ApiProperty({ type: Boolean }) oneOff!: boolean;
  @ApiProperty({ type: Boolean }) chooseChildren!: boolean;
  @ApiProperty({ type: Boolean }) extraCashDetails!: boolean;
}
class AttachDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
}

@Controller('api/programs')
export class ProgramsController {
  constructor(
    @Inject(ProgramsService) private readonly programs: ProgramsService,
    @Inject(TagsService) private readonly rules: TagsService,
  ) {}

  /**
   * Open to `programs` holders (every program) and, read-only, to `approve_applications`, `assistance_log`,
   * `ledger_record_spend` and `beneficiaries` holders (By program) (only the active programs of their countries; Log assistance lists these).
   */
  @Get()
  @AnyPermission(['programs', 'approve_applications', 'assistance_log', 'ledger_record_spend', 'beneficiaries', 'programs_view'], 'global')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<ProgramRow>> {
    return this.programs.list(req.ctx, q);
  }

  @Post()
  @Permission('programs', 'global')
  @ApiBody({ type: CreateProgramDoc })
  create(@Body(new ZodPipe(CreateProgramSchema)) body: CreateProgramInput, @Req() req: { ctx: RequestCtx }): Promise<ProgramRow> {
    return this.programs.create(req.ctx, body);
  }

  /** Marks a program one-time or monthly (Program settings). Audited by the row trigger. */
  @Patch(':id')
  @Permission('programs', 'global')
  @ApiBody({ type: PatchProgramDoc })
  @ApiOkResponse({ type: ProgramDoc })
  @ApiResponse({ status: 404, description: 'program_not_found (programId): the program does not exist' })
  patch(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(PatchProgramSchema)) body: PatchProgramInput,
    @Req() req: { ctx: RequestCtx },
  ): Promise<ProgramRow> {
    return this.programs.patch(req.ctx, id, body);
  }

  @Post(':id/countries')
  @Permission('programs', 'global')
  @ApiBody({ type: AttachDoc })
  attach(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(AttachProgramCountrySchema)) body: AttachProgramCountryInput,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.programs.attachCountry(req.ctx, id, body.countryId);
  }

  /** The program's suggestion rules (global; they never enroll anyone). `updatedAt` null: none saved yet. */
  @Get(':id/rules')
  @AnyPermission(['programs', 'programs_view'], 'global')
  @ApiResponse({ status: 404, description: 'program_not_found (programId)' })
  getRules(@Param('id', new ZodPipe(uuidSchema)) id: string, @Req() req: { ctx: RequestCtx }): Promise<ProgramRules> {
    return this.rules.getProgramRules(req.ctx, id);
  }

  /** Replaces the rules; audited. 400 form_question_locked when a rule uses a question a published form makes optional. */
  @Put(':id/rules')
  @Permission('programs', 'global')
  @ApiBody({ description: 'ProgramRulesBodySchema: {rules}' })
  @ApiResponse({ status: 404, description: 'program_not_found (programId)' })
  @ApiResponse({ status: 400, description: 'form_question_locked (question)' })
  @ApiResponse({ status: 403, description: 'rule_medical_forbidden' })
  putRules(@Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(ProgramRulesBodySchema)) body: ProgramRulesBody, @Req() req: { ctx: RequestCtx }): Promise<ProgramRules> {
    return this.rules.putProgramRules(req.ctx, id, body.rules);
  }

  /** "Test against a family": {ok, results[]}. Medical facts read 'unknown' without `medical` in the family's country. */
  @Post(':id/rules/test')
  @HttpCode(200)
  @Permission('programs', 'global')
  @ApiBody({ description: 'TestProgramRulesSchema: {householdId, rules}' })
  @ApiResponse({ status: 404, description: 'program_not_found or household_not_found' })
  testRules(@Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(TestProgramRulesSchema)) body: TestProgramRulesInput, @Req() req: { ctx: RequestCtx }): Promise<RuleTestResult> {
    return this.rules.testProgramRules(req.ctx, id, body.householdId, body.rules);
  }

  @Get('active-counts')
  @Permission('beneficiaries', 'country')
  @ApiOkResponse({ description: 'Families of x-country-id with an active enrollment, by program id; a program with none is left out', schema: { type: 'object', required: ['counts'], properties: { counts: { type: 'object', additionalProperties: { type: 'integer' } } } } })
  activeCounts(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<ProgramActiveCounts> {
    return this.programs.activeCounts(req.ctx, countryId.toLowerCase());
  }

  @Get(':id/members')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'waiting_list', 'completed', 'ended'] })
  @ApiQuery({ name: 'q', required: false, description: 'Name, family ID or phone' })
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar for Arabic names; English otherwise' })
  @ApiOkResponse({ description: 'ProgramMembersViewSchema: the households of x-country-id enrolled in the program, by name' })
  @ApiResponse({ status: 404, description: 'program_not_found (programId)' })
  members(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Query(new ZodPipe(ProgramMembersQuerySchema)) q: ProgramMembersQuery,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
  ): Promise<ProgramMembersView> {
    return this.programs.members(req.ctx, id, countryId.toLowerCase(), q, statementLang(acceptLanguage));
  }

  @Get(':id/members.csv')
  @Permission('export', 'country')
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'waiting_list', 'completed', 'ended'] })
  @ApiQuery({ name: 'q', required: false, description: 'Name, family ID or phone' })
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar for Arabic headers and labels; English otherwise' })
  @ApiOkResponse({ description: 'The members as CSV: UTF-8 with a BOM, CRLF lines, no phone or ID numbers; sent as an attachment. Audited.', content: { 'text/csv': { schema: { type: 'string' } } } })
  @ApiResponse({ status: 404, description: 'program_not_found (programId)' })
  @ApiResponse({ status: 423, description: 'country_locked (countryName), for every role' })
  async membersCsv(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Query(new ZodPipe(ProgramMembersQuerySchema)) q: ProgramMembersQuery,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): unknown },
  ): Promise<string> {
    const { body, code } = await this.programs.membersCsv(req.ctx, id, countryId.toLowerCase(), q, statementLang(acceptLanguage));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="members-${code}.csv"`);
    return body;
  }
}

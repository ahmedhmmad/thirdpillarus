import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  AID_KINDS, LABEL_COLOURS, PROGRAM_CATEGORIES, ProgramCountrySettingsSchema, RECIPIENT_UNITS, type AllProgramRules, type ProgramCountrySettingsInput, type ProgramCountrySettingsView,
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
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'Offered in these countries from the start' }) countryIds?: string[];
}
class PatchProgramDoc {
  @ApiPropertyOptional({ type: String }) nameAr?: string;
  @ApiPropertyOptional({ type: String }) nameEn?: string;
  @ApiPropertyOptional({ type: Boolean }) active?: boolean;
  @ApiPropertyOptional({ enum: PROGRAM_CATEGORIES }) category?: string;
  @ApiPropertyOptional({ enum: LABEL_COLOURS }) labelColour?: string;
  @ApiPropertyOptional({ enum: RECIPIENT_UNITS, description: 'Aid is given to the family, or to each eligible child (person)' }) aidUnit?: string;
  @ApiPropertyOptional({ enum: AID_KINDS, description: 'The usual kind of aid' }) aidKind?: string;
  @ApiPropertyOptional({ type: Boolean, description: 'true: one time in every country; false: the one-time ones become monthly' }) oneOff?: boolean;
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
  @ApiProperty({ enum: PROGRAM_CATEGORIES, nullable: true }) category!: string | null;
  @ApiProperty({ enum: LABEL_COLOURS }) labelColour!: string;
  @ApiProperty({ enum: RECIPIENT_UNITS }) aidUnit!: string;
  @ApiProperty({ enum: AID_KINDS }) aidKind!: string;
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

  /** What every country shares (Program settings). Audited by the row trigger. */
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

  /** "Duplicate program": settings, rules, partners and countries, never enrollments. The copy is inactive with its schedules off. */
  @Post(':id/duplicate')
  @Permission('programs', 'global')
  @ApiResponse({ status: 201, type: ProgramDoc })
  @ApiResponse({ status: 404, description: 'program_not_found (programId)' })
  @ApiResponse({ status: 403, description: 'rule_medical_forbidden: its rules use medical answers and the caller has no Medical access' })
  duplicate(@Param('id', new ZodPipe(uuidSchema)) id: string, @Req() req: { ctx: RequestCtx }): Promise<ProgramRow> {
    return this.programs.duplicate(req.ctx, id);
  }

  /** How the program runs in x-country-id: frequency, amount, places, months and the distribution schedule. */
  @Get(':id/settings')
  @AnyPermission(['programs', 'programs_view'], 'country')
  @ApiOkResponse({ description: 'ProgramCountrySettingsView' })
  @ApiResponse({ status: 404, description: 'program_not_offered: not offered in this country' })
  countrySettings(@Param('id', new ZodPipe(uuidSchema)) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<ProgramCountrySettingsView> {
    return this.programs.countrySettings(req.ctx, id, countryId.toLowerCase());
  }

  /** Replaces them for x-country-id only; audited. The schedule's distributions are named in the language of Accept-Language. */
  @Put(':id/settings')
  @Permission('programs', 'country')
  @ApiBody({ description: 'ProgramCountrySettingsSchema: {frequency, amount, slots, startMonth, endMonth, schedule}' })
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar names scheduled distributions in Arabic; English otherwise' })
  @ApiOkResponse({ description: 'ProgramCountrySettingsView' })
  @ApiResponse({ status: 404, description: 'program_not_offered or location_not_found' })
  @ApiResponse({ status: 422, description: 'validation_failed' })
  putCountrySettings(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(ProgramCountrySettingsSchema)) body: ProgramCountrySettingsInput,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
  ): Promise<ProgramCountrySettingsView> {
    return this.programs.putCountrySettings(req.ctx, id, countryId.toLowerCase(), body, statementLang(acceptLanguage));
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

  @Delete(':id/countries/:countryId')
  @HttpCode(200)
  @Permission('programs', 'country')
  @ApiResponse({ status: 409, description: 'program_in_use (programName, families, distributions) or program_schedule_on (programName)' })
  detach(
    @Param('id', new ZodPipe(uuidSchema)) id: string, @Param('countryId', new ZodPipe(uuidSchema)) countryId: string, @Req() req: { ctx: RequestCtx },
  ) {
    return this.programs.detachCountry(req.ctx, id, countryId);
  }

  /** Every program's saved rules by program id ("Families suggested by"); a program with none saved is left out. */
  @Get('rules')
  @AnyPermission(['programs', 'programs_view'], 'global')
  @ApiOkResponse({ schema: { type: 'object', required: ['rules', 'tagNames', 'partners'], properties: { rules: { type: 'object', additionalProperties: { type: 'array', items: { type: 'object' } } }, tagNames: { type: 'object', additionalProperties: { type: 'object', required: ['nameEn', 'nameAr'], properties: { nameEn: { type: 'string' }, nameAr: { type: 'string' } } } }, partners: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } } } })
  allRules(@Req() req: { ctx: RequestCtx }): Promise<AllProgramRules> {
    return this.rules.allProgramRules(req.ctx);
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
  @ApiResponse({ status: 403, description: 'permission_denied: also needs beneficiaries in the family\'s country' })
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

import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Req, Res, applyDecorators } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { AddNoteSchema, ASSIGN_FAMILIES_MAX, AssignCaseWorkerSchema, ChangeHeadSchema, CountryIdsQuerySchema, EvacuationUpdateSchema, WouldRentSchema, type WouldRentInput, HouseholdListQuerySchema, PageQuerySchema, uuidSchema, type AddNoteInput, type AssignCaseWorkerInput, type CaseWorkerOption, type ChangeHeadInput, type EvacuationUpdate, type HouseholdListQuery, type HouseholdSummary, type PageQuery } from '@bms/shared';
import { z } from 'zod';
import { readCountries } from '../../platform/country-ids';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { statementLang } from '../money/ledger.controller';
import { CaseWorkersService } from './case-workers.service';
import { HouseholdsService } from './households.service';

const uuidParam = new ZodPipe(uuidSchema);
// Composite cursors carry the head's name, so they can be longer than the 200 characters of the plain id cursor.
const FilterQuerySchema = HouseholdListQuerySchema.extend({ countryIds: CountryIdsQuerySchema });
type FilterQuery = HouseholdListQuery & { countryIds?: string[] };
const ListQuerySchema = FilterQuerySchema.merge(PageQuerySchema.extend({ cursor: z.string().min(1).max(2048).optional() }));
const FilterDocs = () => applyDecorators(
  ApiQuery({ name: 'countryIds', required: false, type: String, description: 'Comma separated; left out: the x-country-id country. 403 country_not_allowed for one the caller cannot read' }),
  ApiQuery({ name: 'status', required: false }),
  ApiQuery({ name: 'zakat', required: false, description: "The head's current zakat outcome (an expired determination counts as needs_review)" }),
  ApiQuery({ name: 'programId', required: false, description: 'Households with a current enrollment (active or waiting list) in this program' }),
  ApiQuery({ name: 'source', required: false }),
  ApiQuery({ name: 'worker', required: false, description: 'The case worker: a user id, me (the caller) or nobody' }),
  ApiQuery({ name: 'q', required: false, description: 'Name, phone, reference code or full ID number' }),
);
const looseBody = new ZodPipe(z.record(z.unknown()));

class PersonDoc {
  @ApiPropertyOptional({ type: String, nullable: true }) nameAr?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) nameEn?: string | null;
  @ApiPropertyOptional({ type: String, example: '1980-01-31' }) dob?: string;
  @ApiPropertyOptional({ enum: ['male', 'female'] }) gender?: string;
  @ApiPropertyOptional({ enum: ['single', 'married', 'divorced', 'widowed'], nullable: true }) maritalStatus?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Sealed on write and never returned. null or empty clears it.' }) idNumber?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Own phone; null or empty clears it.' }) phone?: string | null;
  @ApiPropertyOptional({ type: Boolean }) deceased?: boolean;
  @ApiPropertyOptional({ type: Boolean, description: 'Save although 409 possible_duplicate listed an ID match' }) confirmDuplicates?: boolean;
}
class MemberDoc extends PersonDoc {
  @ApiProperty({ enum: ['spouse', 'child', 'other_child', 'parent', 'sibling', 'other_adult'] }) roleInHousehold!: string;
  @ApiPropertyOptional({ type: String }) relationToHead?: string;
  @ApiPropertyOptional({ enum: ['in_school', 'not_in_school', 'too_young', 'university'] }) schooling?: string;
}
class HeadDoc {
  @ApiProperty({ type: String, format: 'uuid' }) personId!: string;
  @ApiProperty({ type: String }) reason!: string;
}
class NoteDoc {
  @ApiProperty({ type: String }) body!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'A member this note is about' }) personId?: string;
}

/** The country comes from x-country-id (checked by the permission guard), except the list, its summary and its CSV, which can cover several; a record of another country answers 404. */
@Controller('api')
export class HouseholdsController {
  constructor(
    @Inject(HouseholdsService) private readonly households: HouseholdsService,
    @Inject(CaseWorkersService) private readonly caseWorkers: CaseWorkersService,
  ) {}

  @Get('households')
  @Permission('beneficiaries', 'country')
  @FilterDocs()
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuerySchema)) q: FilterQuery & PageQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    const { cursor, limit, countryIds, ...filter } = q;
    return this.households.list(req.ctx, readCountries(req.ctx, countryIds, countryId, 'beneficiaries', req.ctx.beneficiariesCountryIds), filter, { limit, ...(cursor !== undefined ? { cursor } : {}) });
  }

  @Get('households/summary')
  @Permission('beneficiaries', 'country')
  @FilterDocs()
  @ApiOkResponse({ description: 'HouseholdSummarySchema: people on record in the countries (whatever the filter), and the number of families the filter matches' })
  summary(@Query(new ZodPipe(FilterQuerySchema)) q: FilterQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<HouseholdSummary> {
    const { countryIds, ...filter } = q;
    return this.households.summary(req.ctx, readCountries(req.ctx, countryIds, countryId, 'beneficiaries', req.ctx.beneficiariesCountryIds), filter);
  }

  @Get('households.csv')
  @Permission('export', 'country')
  @FilterDocs()
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar for Arabic headers and labels; English otherwise' })
  @ApiOkResponse({ description: 'The filtered list as CSV: UTF-8 with a BOM, CRLF lines, no phone or ID numbers; sent as an attachment. Audited.', content: { 'text/csv': { schema: { type: 'string' } } } })
  @ApiResponse({ status: 422, description: 'export_too_large (max): the filter matches more families than one file holds' })
  @ApiResponse({ status: 423, description: 'country_locked (countryName), for every role' })
  async csv(
    @Query(new ZodPipe(FilterQuerySchema)) q: FilterQuery,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): unknown },
  ): Promise<string> {
    const { countryIds, ...filter } = q;
    const body = await this.households.csv(req.ctx, readCountries(req.ctx, countryIds, countryId, 'export', req.ctx.exportCountryIds), filter, statementLang(acceptLanguage));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="beneficiaries.csv"');
    return body;
  }

  @Get('households/case-workers')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'countryIds', required: false, type: String, description: 'As for the list' })
  @ApiOkResponse({
    description: 'Staff who can follow up families in these countries, and everyone who still holds some (eligible false when they no longer can)',
    schema: { type: 'array', items: { type: 'object', required: ['id', 'nameEn', 'nameAr', 'families', 'eligible'], properties: { id: { type: 'string', format: 'uuid' }, nameEn: { type: 'string' }, nameAr: { type: 'string', nullable: true }, families: { type: 'integer' }, eligible: { type: 'boolean' } } } },
  })
  listCaseWorkers(@Query('countryIds', new ZodPipe(CountryIdsQuerySchema)) countryIds: string[] | undefined, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<CaseWorkerOption[]> {
    return this.caseWorkers.options(req.ctx, readCountries(req.ctx, countryIds, countryId, 'beneficiaries', req.ctx.beneficiariesCountryIds));
  }

  /** Gives families of x-country-id to a case worker (null = nobody): the chosen ones, or all of one person's. All or none; audited. */
  @Post('households/case-worker')
  @HttpCode(200)
  @Permission('approve_applications', 'country')
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar names the person in Arabic in a refusal; English otherwise' })
  @ApiBody({
    description: 'AssignCaseWorkerSchema: the chosen families with the case worker the sender saw (from), or every family of one person (allOf, null = nobody) with the number the sender saw',
    schema: {
      oneOf: [
        { type: 'object', required: ['caseWorkerId', 'families'], properties: { caseWorkerId: { type: 'string', format: 'uuid', nullable: true }, families: { type: 'array', minItems: 1, maxItems: ASSIGN_FAMILIES_MAX, items: { type: 'object', required: ['id', 'from'], properties: { id: { type: 'string', format: 'uuid' }, from: { type: 'string', format: 'uuid', nullable: true } } } } } },
        { type: 'object', required: ['caseWorkerId', 'allOf', 'expected'], properties: { caseWorkerId: { type: 'string', format: 'uuid', nullable: true }, allOf: { type: 'string', format: 'uuid', nullable: true }, expected: { type: 'integer', minimum: 0 } } },
      ],
    },
  })
  @ApiOkResponse({ schema: { type: 'object', required: ['changed'], properties: { changed: { type: 'integer' } } } })
  @ApiResponse({ status: 404, description: 'families_not_found: one is not in this country; user_not_found' })
  @ApiResponse({ status: 409, description: 'case_worker_changed (count): reassigned by someone else meanwhile; nothing was saved' })
  @ApiResponse({ status: 422, description: 'case_worker_not_eligible (name): the account is closed, or has no records_edit in this country' })
  assignCaseWorker(@Body(new ZodPipe(AssignCaseWorkerSchema)) body: AssignCaseWorkerInput, @Headers('x-country-id') countryId: string, @Headers('accept-language') acceptLanguage: string | undefined, @Req() req: { ctx: RequestCtx }) {
    return this.caseWorkers.assign(req.ctx, countryId.toLowerCase(), body, statementLang(acceptLanguage));
  }

  @Get('households/:id')
  @Permission('records', 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.get(req.ctx, countryId, id);
  }

  @Patch('persons/:id')
  @Permission('records_edit', 'country')
  @ApiBody({ type: PersonDoc })
  patchPerson(@Param('id', uuidParam) id: string, @Body(looseBody) body: Record<string, unknown>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.patchPerson(req.ctx, countryId, id, body);
  }

  /** "Would you rent?" of a displaced family. */
  @Patch('households/:id/would-rent')
  @Permission('records_edit', 'country')
  @ApiBody({ description: 'WouldRentSchema: {wouldRent: yes | no | unsure}' })
  patchWouldRent(@Param('id', uuidParam) id: string, @Body(new ZodPipe(WouldRentSchema)) body: WouldRentInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.patchWouldRent(req.ctx, countryId, id, body);
  }

  /** Evacuation answers only (evacuated, and the date when Yes). Needs `medical` and `records_edit` in the country; retags the family. */
  @Patch('persons/:id/evacuation')
  @Permission('records_edit', 'country')
  @ApiBody({ description: 'EvacuationUpdateSchema: {evacuated, evacuatedOn?}' })
  patchEvacuation(@Param('id', uuidParam) id: string, @Body(new ZodPipe(EvacuationUpdateSchema)) body: EvacuationUpdate, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.patchEvacuation(req.ctx, countryId, id, body);
  }

  @Post('households/:id/members')
  @Permission('records_edit', 'country')
  @ApiBody({ type: MemberDoc })
  addMember(@Param('id', uuidParam) id: string, @Body(looseBody) body: Record<string, unknown>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.addMember(req.ctx, countryId, id, body);
  }

  @Post('households/:id/head')
  @Permission('records_edit', 'country')
  @ApiBody({ type: HeadDoc })
  changeHead(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ChangeHeadSchema)) body: ChangeHeadInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.changeHead(req.ctx, countryId, id, body);
  }

  @Post('households/:id/notes')
  @Permission('records_edit', 'country')
  @ApiBody({ type: NoteDoc })
  addNote(@Param('id', uuidParam) id: string, @Body(new ZodPipe(AddNoteSchema)) body: AddNoteInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.addNote(req.ctx, countryId, id, body);
  }

  @Post('persons/:id/id-number')
  @Permission('records', 'country')
  revealIdNumber(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.households.revealIdNumber(req.ctx, countryId, id);
  }
}

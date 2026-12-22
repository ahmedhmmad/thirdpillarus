import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Req, Res, applyDecorators } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { AddNoteSchema, ChangeHeadSchema, CountryIdsQuerySchema, EvacuationUpdateSchema, HouseholdListQuerySchema, PageQuerySchema, uuidSchema, type AddNoteInput, type ChangeHeadInput, type EvacuationUpdate, type HouseholdListQuery, type HouseholdSummary, type PageQuery } from '@bms/shared';
import { z } from 'zod';
import { readCountries } from '../../platform/country-ids';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { statementLang } from '../money/ledger.controller';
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
  constructor(@Inject(HouseholdsService) private readonly households: HouseholdsService) {}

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

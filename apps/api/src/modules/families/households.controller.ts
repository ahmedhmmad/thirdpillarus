import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import { AddNoteSchema, ChangeHeadSchema, EvacuationUpdateSchema, HouseholdListQuerySchema, PageQuerySchema, uuidSchema, type AddNoteInput, type ChangeHeadInput, type EvacuationUpdate, type HouseholdListQuery, type PageQuery } from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { HouseholdsService } from './households.service';

const uuidParam = new ZodPipe(uuidSchema);
// Composite cursors carry the head's name, so they can be longer than the 200 characters of the plain id cursor.
const ListQuerySchema = HouseholdListQuerySchema.merge(PageQuerySchema.extend({ cursor: z.string().min(1).max(2048).optional() }));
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

/** The country comes from x-country-id (checked by the permission guard); a record of another country answers 404. */
@Controller('api')
export class HouseholdsController {
  constructor(@Inject(HouseholdsService) private readonly households: HouseholdsService) {}

  @Get('households')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'zakat', required: false, description: "The head's current zakat outcome (an expired determination counts as needs_review)" })
  @ApiQuery({ name: 'programId', required: false, description: 'Households with a current enrollment (active or waiting list) in this program' })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'q', required: false, description: 'Name, phone, reference code or full ID number' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuerySchema)) q: HouseholdListQuery & PageQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    const { cursor, limit, ...filter } = q;
    return this.households.list(req.ctx, countryId, filter, { limit, ...(cursor !== undefined ? { cursor } : {}) });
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

import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import {
  AttachProgramCountrySchema, CreateProgramSchema, uuidSchema,
  type AttachProgramCountryInput, type CreateProgramInput, type Page, type PageQuery,
} from '@bms/shared';
import { pageQueryPipe } from '../../platform/pagination';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ProgramsService, type ProgramRow } from './programs.service';

class CreateProgramDoc {
  @ApiProperty({ type: String, example: 'food_baskets' }) code!: string;
  @ApiProperty({ type: String }) nameAr!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiPropertyOptional({ type: Boolean, default: true }) active?: boolean;
}
class AttachDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
}

@Controller('api/programs')
export class ProgramsController {
  constructor(@Inject(ProgramsService) private readonly programs: ProgramsService) {}

  /** Open to `programs` holders (every program) and to `approve_applications` holders (only the active programs of their countries, read-only). */
  @Get()
  @AnyPermission(['programs', 'approve_applications'], 'global')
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
}

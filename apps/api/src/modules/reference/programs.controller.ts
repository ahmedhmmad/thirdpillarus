import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  AttachProgramCountrySchema, CreateProgramSchema, PatchProgramSchema, uuidSchema,
  type AttachProgramCountryInput, type CreateProgramInput, type Page, type PageQuery, type PatchProgramInput,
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
  @ApiPropertyOptional({ type: Boolean, default: false, description: 'One-time aid: listed in One-off mode, no enrollment needed' }) oneOff?: boolean;
}
class PatchProgramDoc {
  @ApiProperty({ type: Boolean, description: 'true: a one-time program; false: monthly' }) oneOff!: boolean;
}
class ProgramDoc {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) nameAr!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiProperty({ type: Boolean }) active!: boolean;
  @ApiProperty({ type: Boolean }) oneOff!: boolean;
}
class AttachDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
}

@Controller('api/programs')
export class ProgramsController {
  constructor(@Inject(ProgramsService) private readonly programs: ProgramsService) {}

  /**
   * Open to `programs` holders (every program) and, read-only, to `approve_applications`, `assistance_log` and
   * `ledger_record_spend` holders (only the active programs of their countries; Log assistance lists these).
   */
  @Get()
  @AnyPermission(['programs', 'approve_applications', 'assistance_log', 'ledger_record_spend'], 'global')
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
}

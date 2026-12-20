import { Body, Controller, Get, Headers, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { uuidSchema } from '@bms/shared';
import { z } from 'zod';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { IntakeService } from './intake.service';

const uuidParam = new ZodPipe(uuidSchema);
const DraftCreateSchema = z.object({ payload: z.record(z.unknown()).optional() });
const DraftSaveSchema = z.object({ payload: z.record(z.unknown()) });
const SubmitSchema = z.object({ confirmDuplicates: z.boolean().optional(), formVersion: z.number().int().positive().max(1_000_000).nullable().optional() });

class DraftCreateDoc {
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'The intake form so far. Any idNumber is sealed and removed before storage.' }) payload?: Record<string, unknown>;
}
class DraftSaveDoc {
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'The whole intake form (replaces the draft). Any idNumber is sealed and removed before storage.' }) payload!: Record<string, unknown>;
}
class SubmitDoc {
  @ApiPropertyOptional({ type: Boolean, description: 'Submit although 409 possible_duplicate listed matches' }) confirmDuplicates?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'The published form version the form was filled in with (400 form_version_unknown when this location has no such version)' }) formVersion?: number | null;
}

/** The country comes from x-country-id (checked by the permission guard). */
@Controller('api/intake/drafts')
export class IntakeController {
  constructor(@Inject(IntakeService) private readonly intake: IntakeService) {}

  @Post()
  @Permission('intake', 'country')
  @ApiBody({ type: DraftCreateDoc })
  create(@Body(new ZodPipe(DraftCreateSchema)) body: z.output<typeof DraftCreateSchema>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.intake.createDraft(req.ctx, countryId, body.payload);
  }

  @Put(':id')
  @Permission('intake', 'country')
  @ApiBody({ type: DraftSaveDoc })
  save(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DraftSaveSchema)) body: z.output<typeof DraftSaveSchema>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.intake.saveDraft(req.ctx, countryId, id, body.payload);
  }

  @Post(':id/submit')
  @Permission('intake', 'country')
  @Idempotent()
  @ApiBody({ type: SubmitDoc })
  submit(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SubmitSchema)) body: z.output<typeof SubmitSchema>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.intake.submit(req.ctx, countryId, id, body.confirmDuplicates === true, { formVersion: body.formVersion ?? null });
  }
}

/**
 * The published form version of the active country, for staff intake (Phase 5a). A signed-in route like the other staff routes: it never
 * uses the public form's address limit, so a flood on the public form cannot block case workers. {version: null, overrides: {}}: none published.
 */
@Controller('api/intake/form')
export class IntakeFormController {
  constructor(@Inject(IntakeService) private readonly intake: IntakeService) {}

  @Get()
  @Permission('intake', 'country')
  get(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.intake.publishedForm(req.ctx, countryId);
  }
}

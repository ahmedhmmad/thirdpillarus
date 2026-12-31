import { Body, Controller, Get, Headers, HttpException, Inject, Param, Post, Put, Req, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiBody, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES, uuidSchema } from '@bms/shared';
import { z } from 'zod';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { RateLimitService } from '../public/rate-limit.service';
import { IntakeService } from './intake.service';
import { IntakeUploadsService, type IntakeFileRequest } from './intake-uploads.service';

/**
 * The per-user limit of staff intake (120 a minute, rate-limit.service.ts). Keyed by user, never by address: a flood on the public form,
 * or another case worker's busy day, never blocks this one. The service lives in the public module (importing it would make a module
 * cycle), so each controller looks it up once at startup and the app refuses to start without it: the limit never fails open.
 */
async function staffLimit(limits: RateLimitService, ctx: RequestCtx): Promise<void> {
  const wait = await limits.hit('staff_intake', ctx.userId);
  if (wait > 0) {
    throw new HttpException({
      error: 'staff_intake_rate', retryAfterSeconds: wait,
      message: `Too many intake requests from your account in a minute. Wait ${wait} seconds, then try again.`,
    }, 429);
  }
}

const uuidParam = new ZodPipe(uuidSchema);
const DraftCreateSchema = z.object({ payload: z.record(z.unknown()).optional() });
const DraftSaveSchema = z.object({ payload: z.record(z.unknown()) });
const SubmitSchema = z.object({ confirmDuplicates: z.boolean().optional(), formVersion: z.number().int().positive().max(1_000_000).nullable().optional() });

const FileRequestSchema = z.object({
  personKey: z.string().min(1).max(100), question: z.string().min(1).max(100), contentType: z.enum(DOCUMENT_CONTENT_TYPES), size: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
}).strict();

class FileRequestDoc {
  @ApiProperty({ type: String, description: 'The person, by the key used on the form' }) personKey!: string;
  @ApiProperty({ type: String, description: 'The question the form answered with a file' }) question!: string;
  @ApiProperty({ type: String, enum: DOCUMENT_CONTENT_TYPES }) contentType!: string;
  @ApiProperty({ type: Number, description: 'Size in bytes' }) size!: number;
}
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

/** The rate-limit service, from the public module; throws at startup when it is missing. */
function limitsFrom(refs: ModuleRef): RateLimitService {
  const limits = refs.get(RateLimitService, { strict: false }) as RateLimitService | undefined;
  if (!limits) throw new Error('RateLimitService is missing: staff intake cannot start without its per-user limit');
  return limits;
}

/** The country comes from x-country-id (checked by the permission guard). */
@Controller('api/intake/drafts')
export class IntakeController implements OnModuleInit {
  private limits!: RateLimitService;
  constructor(
    @Inject(IntakeService) private readonly intake: IntakeService,
    @Inject(IntakeUploadsService) private readonly uploads: IntakeUploadsService,
    @Inject(ModuleRef) private readonly refs: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.limits = limitsFrom(this.refs);
  }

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
  async submit(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SubmitSchema)) body: z.output<typeof SubmitSchema>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    await staffLimit(this.limits, req.ctx);
    return this.intake.submit(req.ctx, countryId, id, body.confirmDuplicates === true, { formVersion: body.formVersion ?? null });
  }

  /** A file the submitted form said it has: where to send it. For the sender, who may not be allowed to open the family. */
  @Post(':id/files')
  @Permission('intake', 'country')
  @ApiBody({ type: FileRequestDoc })
  file(@Param('id', uuidParam) id: string, @Body(new ZodPipe(FileRequestSchema)) body: IntakeFileRequest, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.uploads.request(req.ctx, countryId, id, body);
  }

  @Post(':id/files/:documentId/confirm')
  @Permission('intake', 'country')
  fileArrived(@Param('id', uuidParam) id: string, @Param('documentId', uuidParam) documentId: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.uploads.confirm(req.ctx, countryId, id, documentId);
  }
}

/**
 * The published form version of the active country, for staff intake (Phase 5a). A signed-in route like the other staff routes: it never
 * uses the public form's address limit, so a flood on the public form cannot block case workers. {version: null, overrides: {}}: none published.
 */
@Controller('api/intake/form')
export class IntakeFormController implements OnModuleInit {
  private limits!: RateLimitService;
  constructor(@Inject(IntakeService) private readonly intake: IntakeService, @Inject(ModuleRef) private readonly refs: ModuleRef) {}

  onModuleInit(): void {
    this.limits = limitsFrom(this.refs);
  }

  @Get()
  @Permission('intake', 'country')
  async get(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    await staffLimit(this.limits, req.ctx);
    return this.intake.publishedForm(req.ctx, countryId);
  }
}

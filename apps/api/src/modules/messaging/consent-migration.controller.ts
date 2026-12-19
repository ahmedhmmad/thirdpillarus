import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import {
  ConsentMigrationDryRunSchema, ConsentMigrationRunSchema, ConsentMigrationUndoSchema, MIGRATION_CATEGORIES, ResolveConsentExceptionSchema, uuidSchema,
  type ConsentMigrationDryRunInput, type ConsentMigrationRunInput, type ConsentMigrationUndoInput, type MigrationCategory, type ResolveConsentExceptionInput,
} from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { ConsentMigrationService, type BatchView, type DryRunView, type ExceptionView } from './consent-migration.service';

const uuidParam = new ZodPipe(uuidSchema);
type Req = { ctx: RequestCtx };

/**
 * The legacy consent migration (design 7): System Admin only (`consent_migration`, global). The services check the permission again for the
 * batch's country, because the database lets any API session write these tables. Running in production needs the separate SSM authorization.
 */
@Controller('api/consent-migration')
export class ConsentMigrationController {
  constructor(@Inject(ConsentMigrationService) private readonly migration: ConsentMigrationService) {}

  /** Writes no consent and no exception: it classifies every existing beneficiary and returns counts, masked samples and the dry run's id. */
  @Post('dry-run')
  @HttpCode(200)
  @Permission('consent_migration', 'global')
  @ApiBody({ schema: toSchema(ConsentMigrationDryRunSchema) })
  dryRun(@Body(new ZodPipe(ConsentMigrationDryRunSchema)) body: ConsentMigrationDryRunInput, @Headers('x-country-id') countryId: string | undefined, @Req() req: Req): Promise<DryRunView> {
    return this.migration.dryRun(req.ctx, body, countryId);
  }

  /** The full masked list of one category of a dry run, as CSV text. */
  @Get('dry-runs/:id/list')
  @Permission('consent_migration', 'global')
  list(@Param('id', uuidParam) id: string, @Query('category') category: string, @Req() req: Req): Promise<{ csv: string; count: number }> {
    if (!(MIGRATION_CATEGORIES as readonly string[]).includes(category)) throw new BadRequestException({ error: 'invalid_request', message: 'category is not a dry-run category' });
    return this.migration.list(req.ctx, id, category as MigrationCategory);
  }

  /** Authorizes one dry run (its id, the typed `RUN <count>`) and queues the worker. */
  @Post('run')
  @HttpCode(200)
  @Permission('consent_migration', 'global')
  @ApiBody({ schema: toSchema(ConsentMigrationRunSchema) })
  run(@Body(new ZodPipe(ConsentMigrationRunSchema)) body: ConsentMigrationRunInput, @Req() req: Req): Promise<BatchView> {
    return this.migration.run(req.ctx, body);
  }

  @Get('batches')
  @Permission('consent_migration', 'global')
  batches(@Req() req: Req): Promise<BatchView[]> {
    return this.migration.batches(req.ctx);
  }

  /** Appends `withdrawn` events (source legacy_undo) for what the batch still holds; it never deletes. */
  @Post('batches/:id/undo')
  @HttpCode(200)
  @Permission('consent_migration', 'global')
  @ApiBody({ schema: toSchema(ConsentMigrationUndoSchema) })
  undo(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ConsentMigrationUndoSchema)) body: ConsentMigrationUndoInput, @Req() req: Req): Promise<{ withdrawn: number; batch: BatchView }> {
    return this.migration.undo(req.ctx, id, body.reason);
  }
}

/** Consent follow-up items (design 12.5): a System Admin or a Country Manager of the country (`x-country-id`). */
@Controller('api/consent-exceptions')
export class ConsentExceptionsController {
  constructor(@Inject(ConsentMigrationService) private readonly migration: ConsentMigrationService) {}

  @Get()
  @AnyPermission(['consent_migration', 'approve_overrides'], 'country')
  list(
    @Headers('x-country-id') countryId: string, @Query('status') status: string | undefined, @Query('kind') kind: string | undefined, @Req() req: Req,
  ): Promise<ExceptionView[]> {
    if (status !== undefined && status !== 'open' && status !== 'resolved') throw new BadRequestException({ error: 'invalid_request', message: 'status must be open or resolved' });
    return this.migration.exceptions(req.ctx, countryId.toLowerCase(), { status, kind });
  }

  /** Records the arrangement and grants or declines per person within the batch's evidence scope. */
  @Post()
  @HttpCode(200)
  @AnyPermission(['consent_migration', 'approve_overrides'], 'country')
  @ApiBody({ schema: toSchema(ResolveConsentExceptionSchema) })
  resolve(@Body(new ZodPipe(ResolveConsentExceptionSchema)) body: ResolveConsentExceptionInput, @Headers('x-country-id') countryId: string, @Req() req: Req): Promise<ExceptionView> {
    return this.migration.resolve(req.ctx, countryId.toLowerCase(), body);
  }
}

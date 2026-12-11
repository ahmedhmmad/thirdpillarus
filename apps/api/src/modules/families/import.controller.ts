import { Controller, Get, Headers, Inject, Param, PayloadTooLargeException, Post, Query, Req, UnsupportedMediaTypeException } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiQuery } from '@nestjs/swagger';
import type { IncomingMessage } from 'node:http';
import { ImportMappingSchema, MAX_IMPORT_BYTES, uuidSchema, type ImportMapping } from '@bms/shared';
import { z } from 'zod';
import { AllPermissions, Idempotent } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ImportService } from './import.service';

const DRAIN_LIMIT_BYTES = 3 * MAX_IMPORT_BYTES;
const uuidParam = new ZodPipe(uuidSchema);

const CreateQuerySchema = z.object({
  fileName: z.string().trim().min(1).max(255).default('import.csv'),
  mapping: z
    .string()
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'mapping must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(ImportMappingSchema),
});
type CreateQuery = { fileName: string; mapping: ImportMapping };

/**
 * Reads the raw `text/csv` body, refusing anything over 5 MB (the API has no multipart parser). An oversize body is drained, not kept,
 * up to a hard cap, so the client gets its 413 instead of a reset connection.
 */
async function readCsv(req: IncomingMessage): Promise<Buffer> {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('text/csv')) throw new UnsupportedMediaTypeException({ error: 'csv_required' });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > DRAIN_LIMIT_BYTES) break;
    if (size <= MAX_IMPORT_BYTES) chunks.push(c);
  }
  if (size > MAX_IMPORT_BYTES) throw new PayloadTooLargeException({ error: 'file_too_large' });
  return Buffer.concat(chunks);
}

/** Every route needs `beneficiaries` AND `approve_applications` in the country of x-country-id (an import creates households that skip the intake form). */
@Controller('api')
export class ImportController {
  constructor(@Inject(ImportService) private readonly imports: ImportService) {}

  @Post('imports')
  @AllPermissions(['beneficiaries', 'approve_applications'], 'country')
  @ApiConsumes('text/csv')
  @ApiBody({ description: 'The CSV file itself (UTF-8, at most 5 MB and 5,000 rows)', schema: { type: 'string' } })
  @ApiQuery({ name: 'fileName', required: false })
  @ApiQuery({ name: 'mapping', required: true, description: 'JSON ImportMapping: { columns: { <field>: <CSV header> }, includeDuplicates? }' })
  async create(@Query(new ZodPipe(CreateQuerySchema)) q: CreateQuery, @Headers('x-country-id') countryId: string, @Req() req: IncomingMessage & { ctx: RequestCtx }) {
    return this.imports.create(req.ctx, countryId.toLowerCase(), await readCsv(req), q.fileName, q.mapping);
  }

  @Post('imports/:id/validate')
  @AllPermissions(['beneficiaries', 'approve_applications'], 'country')
  validate(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.imports.validate(req.ctx, countryId.toLowerCase(), id);
  }

  @Post('imports/:id/commit')
  @AllPermissions(['beneficiaries', 'approve_applications'], 'country')
  @Idempotent()
  commit(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.imports.commit(req.ctx, countryId.toLowerCase(), id);
  }

  @Get('imports/:id')
  @AllPermissions(['beneficiaries', 'approve_applications'], 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.imports.get(req.ctx, countryId.toLowerCase(), id);
  }
}

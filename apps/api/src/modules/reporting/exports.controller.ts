import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { ApiAcceptedResponse, ApiBody, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { uuidSchema, type Export } from '@bms/shared';
import { AnyPermission, Authenticated, Idempotent } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ExportsService, LEDGER_ANY } from './exports.service';

const refusal: SchemaObject = { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' }, params: { type: 'object', additionalProperties: true } } };
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const lang: SchemaObject = { type: 'string', enum: ['en', 'ar'] };
const zone: SchemaObject = { type: 'string', example: 'Africa/Cairo', description: 'IANA time zone the PDF shows its times in' };
const createBody: SchemaObject = {
  oneOf: [
    {
      type: 'object', required: ['kind', 'countryIds', 'period', 'sections', 'lang', 'displayTimeZone'],
      properties: {
        kind: { type: 'string', enum: ['dashboard'] }, countryIds: { type: 'array', items: uuid, minItems: 1, maxItems: 20 },
        period: {
          oneOf: [
            { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['month', 'd30', 'quarter', 'year'] } } },
            { type: 'object', required: ['kind', 'from', 'to'], properties: { kind: { type: 'string', enum: ['custom'] }, from: { type: 'string', example: '2026-12-01' }, to: { type: 'string', example: '2026-12-15' } } },
          ],
        },
        sections: { type: 'array', minItems: 1, items: { type: 'string', enum: ['key_figures', 'applications', 'people_served', 'assistance'] } },
        lang, displayTimeZone: zone,
        snapshotVersions: { type: 'array', maxItems: 20, items: { type: 'object', required: ['countryId', 'version'], properties: { countryId: uuid, version: { type: 'string' } } }, description: 'The versions the page showed (DashboardResponse.countries[].snapshotVersion): the export freezes exactly those.' },
      },
    },
    { type: 'object', required: ['kind', 'personId', 'lang', 'displayTimeZone'], properties: { kind: { type: 'string', enum: ['statement'] }, personId: uuid, lang, displayTimeZone: zone } },
  ],
};
const exportView: SchemaObject = {
  type: 'object', required: ['id', 'kind', 'status', 'fileName', 'createdAt', 'dataAsOf'],
  properties: {
    id: uuid, kind: { type: 'string', enum: ['dashboard', 'statement'] }, status: { type: 'string', enum: ['queued', 'running', 'done', 'failed'] }, fileName: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' }, finishedAt: { type: 'string', format: 'date-time' }, dataAsOf: { type: 'string', format: 'date-time' },
    error: { type: 'string', description: 'Why a failed export failed: an error code the web shows as errors.<code>' }, errorParams: { type: 'object', additionalProperties: true },
  },
};
const uuidParam = new ZodPipe(uuidSchema);

/**
 * PDF exports. The figures or rows are frozen on the server when the export is requested; the worker renders only that.
 * The list, status and download routes need only a session: an export belongs to its requester (row security), and a user who
 * lost the permission must still reach their own export to be told why the download is refused (403 permission_revoked).
 */
@Controller('api')
export class ExportsController {
  constructor(@Inject(ExportsService) private readonly service: ExportsService) {}

  @Post('reports/exports')
  @AnyPermission(['export', ...LEDGER_ANY], 'country')
  @Idempotent()
  @HttpCode(202)
  @ApiBody({ schema: createBody, description: 'CreateExportSchema. A dashboard export needs `export` in every country listed; a statement needs a ledger permission in the country of x-country-id, which must be the person\'s country.' })
  @ApiAcceptedResponse({ schema: { type: 'object', required: ['id'], properties: { id: uuid } }, description: 'The export is queued; poll GET /api/reports/exports/{id}.' })
  @ApiResponse({ status: 403, description: 'permission_needed (needsPermission, countryName)', schema: refusal })
  @ApiResponse({ status: 409, description: 'snapshot_stale: the version on screen is no longer kept; reload the dashboard', schema: refusal })
  @ApiResponse({ status: 422, description: 'sections_required, time_zone_invalid, period_invalid or countries_duplicate; also idempotency_key_reused', schema: refusal })
  @ApiResponse({ status: 423, description: 'country_locked (countryName), for every role', schema: refusal })
  @ApiResponse({ status: 429, description: 'export_limit (max): three exports are already queued or running', schema: refusal })
  create(@Body() body: unknown, @Headers('x-country-id') countryId: string | undefined, @Req() req: { ctx: RequestCtx }) {
    return this.service.create(req.ctx, body, countryId ?? '');
  }

  @Get('reports/exports')
  @Authenticated()
  @ApiOkResponse({ schema: { type: 'array', items: exportView, maxItems: 10 }, description: 'The requester\'s last 10 exports, newest first.' })
  list(@Req() req: { ctx: RequestCtx }): Promise<Export[]> {
    return this.service.list(req.ctx);
  }

  @Get('reports/exports/:id')
  @Authenticated()
  @ApiOkResponse({ schema: exportView, description: 'ExportSchema: the status of one export. Never carries the frozen data.' })
  @ApiResponse({ status: 404, description: 'export_not_found (also for another user\'s export)', schema: refusal })
  get(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }): Promise<Export> {
    return this.service.get(req.ctx, id);
  }

  @Get('reports/exports/:id/download')
  @Authenticated()
  @ApiOkResponse({ schema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } }, description: 'A short-lived link; the download is audited.' })
  @ApiResponse({ status: 403, description: 'permission_revoked (countryName)', schema: refusal })
  @ApiResponse({ status: 404, description: 'export_not_found', schema: refusal })
  @ApiResponse({ status: 409, description: 'export_not_ready (status)', schema: refusal })
  @ApiResponse({ status: 410, description: 'export_expired (days)', schema: refusal })
  @ApiResponse({ status: 423, description: 'country_locked (countryName)', schema: refusal })
  download(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }) {
    return this.service.download(req.ctx, id);
  }
}

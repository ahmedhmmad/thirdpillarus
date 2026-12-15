import { Controller, Get, HttpException, Post } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Permission } from '../../platform/permission';

const notImplemented = (): never => {
  throw new HttpException({ error: 'not_implemented', message: 'This endpoint is not built yet.', params: {} }, 501);
};

/**
 * TEMPORARY: the Phase 4a export routes, so the OpenAPI document and the web types exist from Task 1.
 * Deleted in Task 8 (exports). The dashboard routes are real since Task 4 (dashboard.controller.ts).
 */
@Controller('api')
export class ReportingStubsController {
  @Post('reports/exports')
  @Permission('export', 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  createExport(): never { return notImplemented(); }

  @Get('reports/exports')
  @Permission('export', 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  listExports(): never { return notImplemented(); }

  @Get('reports/exports/:id')
  @Permission('export', 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  getExport(): never { return notImplemented(); }

  @Get('reports/exports/:id/download')
  @Permission('export', 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  download(): never { return notImplemented(); }
}

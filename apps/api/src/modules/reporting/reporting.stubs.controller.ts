import { Controller, Get, HttpException, Post } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { AnyPermission, Permission } from '../../platform/permission';

const notImplemented = (): never => {
  throw new HttpException({ error: 'not_implemented', message: 'This endpoint is not built yet.', params: {} }, 501);
};

/**
 * TEMPORARY: the Phase 4a routes, so the OpenAPI document and the web types exist from Task 1.
 * Deleted in Task 4 (dashboard) and Task 8 (exports).
 */
@Controller('api')
export class ReportingStubsController {
  @Get('dashboard')
  @Permission('dashboard', 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  dashboard(): never { return notImplemented(); }

  @Get('dashboard/recent')
  @AnyPermission(['records', 'approve_applications'], 'country')
  @ApiResponse({ status: 501, description: 'Not built yet.' })
  recent(): never { return notImplemented(); }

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

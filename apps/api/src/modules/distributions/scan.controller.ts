import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { ScanRequestSchema, uuidSchema, type ScanRequestInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from './distributions.openapi';
import { ScanService, type ScanResponse } from './scan.service';

/** The token travels only in the body (never in a URL or query string) and is never logged. */
@Controller('api')
export class ScanController {
  constructor(@Inject(ScanService) private readonly scan: ScanService) {}

  @Post('distributions/:id/scan')
  @Permission('distributions', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(ScanRequestSchema) })
  resolve(
    @Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(ScanRequestSchema)) body: ScanRequestInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<ScanResponse> {
    return this.scan.resolve(req.ctx, id, body, c.toLowerCase());
  }
}

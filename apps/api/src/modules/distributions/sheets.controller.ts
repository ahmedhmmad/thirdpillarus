import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES, SignedSheetSchema, UploadDocumentSchema, uuidSchema, type SignedSheetInput } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from './distributions.openapi';
import { SheetsService, type PrintSheet, type SignedSheetView } from './sheets.service';

const uuidParam = new ZodPipe(uuidSchema);
const UploadBody = UploadDocumentSchema.omit({ documentTypeId: true });

/** The country is the x-country-id header, checked by the permission guard; a distribution of another country answers 404. */
@Controller('api')
export class SheetsController {
  constructor(@Inject(SheetsService) private readonly sheets: SheetsService) {}

  @Get('distributions/:id/sheet')
  @Permission('distributions', 'country')
  printSheet(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<PrintSheet> {
    return this.sheets.printRows(req.ctx, c.toLowerCase(), id);
  }

  @Get('distributions/:id/signed-sheets')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  list(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<SignedSheetView[]> {
    return this.sheets.list(req.ctx, c.toLowerCase(), id);
  }

  @Get('distributions/:id/signed-sheets/:documentId/url')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  url(@Param('id', uuidParam) id: string, @Param('documentId', uuidParam) documentId: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ url: string; expiresInSeconds: number }> {
    return this.sheets.url(req.ctx, c.toLowerCase(), id, documentId);
  }

  @Post('distributions/:id/signed-sheets/upload')
  @Permission('distributions', 'country')
  @ApiBody({ schema: { type: 'object', required: ['contentType', 'size'], properties: { contentType: { type: 'string', enum: [...DOCUMENT_CONTENT_TYPES] }, size: { type: 'integer', maximum: MAX_DOCUMENT_BYTES } } } })
  upload(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(UploadBody)) body: { contentType: (typeof DOCUMENT_CONTENT_TYPES)[number]; size: number },
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<{ documentId: string; uploadUrl: string }> {
    return this.sheets.requestUpload(req.ctx, c.toLowerCase(), id, body);
  }

  @Post('distributions/:id/signed-sheets')
  @Permission('distributions', 'country')
  @ApiBody({ schema: toSchema(SignedSheetSchema) })
  attach(
    @Param('id', uuidParam) id: string, @Body(new ZodPipe(SignedSheetSchema)) body: SignedSheetInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<SignedSheetView> {
    return this.sheets.attach(req.ctx, c.toLowerCase(), id, body.documentId);
  }

  @Delete('distributions/:id/signed-sheets/:sid')
  @Permission('distributions', 'country')
  @HttpCode(204)
  async remove(@Param('id', uuidParam) id: string, @Param('sid', uuidParam) sid: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<void> {
    await this.sheets.remove(req.ctx, c.toLowerCase(), id, sid);
  }
}

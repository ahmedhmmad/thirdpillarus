import { BadRequestException, Body, Controller, Delete, Get, Headers, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import {
  DOCUMENT_AREAS,
  DocumentTypeCreateSchema,
  DocumentTypePatchSchema,
  MissingDocumentSchema,
  UploadDocumentSchema,
  uuidSchema,
  type DocumentTypeCreateInput,
  type DocumentTypePatchInput,
  type MissingDocumentInput,
  type UploadDocumentInput,
} from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { DocumentsService } from './documents.service';

const uuidParam = new ZodPipe(uuidSchema);
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };

/**
 * Document types are global and locked (`document_types`). Documents follow the Task 8 ruling: reading a file's URL needs `records`,
 * everything that writes needs `records_edit`. A medical document answers 404, never 403, to a caller without `medical`.
 */
@Controller('api')
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  // Staff pick a type when they upload, so reading the list is open to `records` as well as to the admins who edit it.
  @Get('document-types')
  @AnyPermission(['document_types', 'records'], 'global')
  listTypes(@Req() req: { ctx: RequestCtx }) {
    return this.documents.listTypes(req.ctx);
  }

  @Post('document-types')
  @Permission('document_types', 'global')
  @ApiBody({ schema: obj({ nameAr: str, nameEn: str, area: { type: 'string', enum: [...DOCUMENT_AREAS] } }, ['nameAr', 'nameEn', 'area']) })
  createType(@Body(new ZodPipe(DocumentTypeCreateSchema)) body: DocumentTypeCreateInput, @Req() req: { ctx: RequestCtx }) {
    return this.documents.createType(req.ctx, body);
  }

  @Patch('document-types/:id')
  @Permission('document_types', 'global')
  @ApiBody({ schema: obj({ nameAr: str, nameEn: str, active: { type: 'boolean' }, defaultFor: { type: 'array', items: str, description: 'Upload fields that default to this type' } }) })
  patchType(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DocumentTypePatchSchema)) body: DocumentTypePatchInput, @Req() req: { ctx: RequestCtx }) {
    return this.documents.patchType(req.ctx, id, body);
  }

  @Delete('document-types/:id')
  @Permission('document_types', 'global')
  deleteType() {
    throw new BadRequestException({ error: 'document_type_delete_disabled', message: 'Document types are never deleted, because documents may use them. Switch the type off instead.' });
  }

  @Post('persons/:id/documents')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: obj({ documentTypeId: uuid, contentType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] }, size: { type: 'integer', maximum: 10485760 } }, ['documentTypeId', 'contentType', 'size']) })
  requestUpload(@Param('id', uuidParam) id: string, @Body(new ZodPipe(UploadDocumentSchema)) body: UploadDocumentInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.documents.requestUpload(req.ctx, countryId, id, body);
  }

  @Post('documents/:id/confirm')
  @Permission('records_edit', 'country')
  confirm(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.documents.confirm(req.ctx, countryId, id);
  }

  @Post('persons/:id/documents/missing')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: obj({ documentTypeId: uuid, reason: { type: 'string', enum: ['lost', 'elsewhere', 'being_issued', 'never_had', 'other'] } }, ['documentTypeId', 'reason']) })
  markMissing(@Param('id', uuidParam) id: string, @Body(new ZodPipe(MissingDocumentSchema)) body: MissingDocumentInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.documents.markMissing(req.ctx, countryId, id, body);
  }

  @Get('documents/:id/url')
  @Permission('records', 'country')
  url(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.documents.url(req.ctx, countryId, id);
  }
}

import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import {
  PageQuerySchema, PartnerDocumentSchema, UploadDocumentSchema, PartnerPatchSchema, PartnerSchema, ProgramPartnersSchema, uuidSchema,
  type Page, type PartnerDocumentInput, type UploadDocumentInput, type PartnerPatchInput, type ProgramPartnersInput,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { DocumentsService } from '../families/documents.service';
import { PartnersService, type PartnerDetail, type PartnerDocumentRow, type PartnerRow, type PartnerSnapshot } from './partners.service';

/**
 * A draft needs only a name and a type; saving it as active (status 'active') is checked by the service so the refusal
 * names the missing fields (partner_incomplete).
 */
const CreateBody = PartnerSchema.partial().required({ name: true, type: true }).extend({ status: z.enum(['draft', 'active']).optional() }).strict();
type CreateBodyInput = z.output<typeof CreateBody>;
const ListQuery = PageQuerySchema.extend({
  q: z.string().trim().min(1).max(200).optional(),
  status: z.enum(['draft', 'active']).optional(),
});
const uuidParam = new ZodPipe(uuidSchema);
const str = { type: 'string' };
const partnerFields = {
  name: str, type: { type: 'string', enum: ['masjid', 'charity', 'foundation', 'company', 'community_group', 'other'] }, registrationId: str, country: str,
  address: str, mediaUrl: str, contactName: str, contactEmail: str, contactPhone: str, status: { type: 'string', enum: ['draft', 'active'] },
};

/** Partners are organization-wide: any country the user holds the permission in may read and write them. */
@Controller('api')
export class PartnersController {
  constructor(
    @Inject(PartnersService) private readonly partners: PartnersService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  @Get('partners')
  @AnyPermission(['partners', 'distributions', 'programs'], 'country') // programs: who funds a program is part of its settings
  @ApiQuery({ name: 'q', required: false, description: 'Words of the name' })
  @ApiQuery({ name: 'status', required: false, enum: ['draft', 'active'] })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>, @Req() req: { ctx: RequestCtx }): Promise<Page<PartnerRow>> {
    return this.partners.list(req.ctx, q);
  }

  @Post('partners')
  @Permission('partners', 'country')
  @ApiBody({ schema: { type: 'object', required: ['name', 'type'], properties: partnerFields } })
  create(@Body(new ZodPipe(CreateBody)) body: CreateBodyInput, @Req() req: { ctx: RequestCtx }): Promise<PartnerRow> {
    return this.partners.create(req.ctx, body as never);
  }

  @Get('partners/:id')
  @AnyPermission(['partners', 'distributions'], 'country')
  get(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }): Promise<PartnerDetail> {
    return this.partners.get(req.ctx, id);
  }

  @Patch('partners/:id')
  @Permission('partners', 'country')
  @ApiBody({ schema: { type: 'object', properties: partnerFields } })
  patch(@Param('id', uuidParam) id: string, @Body(new ZodPipe(PartnerPatchSchema)) body: PartnerPatchInput, @Req() req: { ctx: RequestCtx }): Promise<PartnerRow> {
    return this.partners.patch(req.ctx, id, body);
  }

  /** A presigned upload of a partner file through the Phase 2 documents path; the row is partner-owned. Finish with POST /api/documents/:id/confirm, then attach. */
  @Post('partners/:id/documents/upload')
  @Permission('partners', 'country')
  @ApiBody({ schema: { type: 'object', required: ['documentTypeId', 'contentType', 'size'], properties: { documentTypeId: { type: 'string', format: 'uuid' }, contentType: str, size: { type: 'integer' } } } })
  upload(@Param('id', uuidParam) id: string, @Body(new ZodPipe(UploadDocumentSchema)) body: UploadDocumentInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ documentId: string; uploadUrl: string }> {
    return this.documents.requestOwnerUpload(req.ctx, c.toLowerCase(), { kind: 'partner', id }, body.documentTypeId, body);
  }

  @Post('partners/:id/documents')
  @Permission('partners', 'country')
  @ApiBody({ schema: { type: 'object', required: ['docType', 'documentId'], properties: {
    docType: { type: 'string', enum: ['mou', 'charity_status', 'tax_exemption', 'registration_certificate', 'other_legal'] },
    documentId: { type: 'string', format: 'uuid' }, signedOn: { type: 'string', example: '2026-12-10' },
  } } })
  addDocument(@Param('id', uuidParam) id: string, @Body(new ZodPipe(PartnerDocumentSchema)) body: PartnerDocumentInput, @Req() req: { ctx: RequestCtx }): Promise<PartnerDocumentRow> {
    return this.partners.addDocument(req.ctx, id, body);
  }

  @Get('partners/:id/documents/:documentId/url')
  @Permission('partners', 'country')
  fileUrl(@Param('id', uuidParam) id: string, @Param('documentId', uuidParam) documentId: string, @Req() req: { ctx: RequestCtx }): Promise<{ url: string; expiresInSeconds: number }> {
    return this.partners.url(req.ctx, id, documentId);
  }

  @Get('partners/:id/snapshot')
  @AnyPermission(['partners', 'distributions'], 'country')
  snapshot(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }): Promise<PartnerSnapshot> {
    return this.partners.snapshot(req.ctx, id);
  }

  @Put('programs/:id/partners')
  @Permission('programs', 'country')
  @ApiBody({ schema: { type: 'object', required: ['partnerIds'], properties: { partnerIds: { type: 'array', items: { type: 'string', format: 'uuid' } } } } })
  setProgramPartners(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ProgramPartnersSchema)) body: ProgramPartnersInput, @Req() req: { ctx: RequestCtx }) {
    return this.partners.setProgramPartners(req.ctx, id, body.partnerIds);
  }
}

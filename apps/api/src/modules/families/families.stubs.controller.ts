/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Body, Controller, Delete, Get, NotImplementedException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiQuery } from '@nestjs/swagger';
import {
  MissingDocumentSchema,
  ReviewDecisionSchema,
  SafeguardingSchema,
  UploadDocumentSchema,
  ZakatReviewSchema,
  ZakatSettingsInputSchema,
  reasonSchema,
  uuidSchema,
  type MissingDocumentInput,
  type ReviewDecisionInput,
  type SafeguardingInput,
  type UploadDocumentInput,
  type ZakatReviewInput,
  type ZakatSettingsInput,
} from '@bms/shared';
import { z } from 'zod';
import { Authenticated, Idempotent, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, deleted in Task 7): publishes every Phase 2 route in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands.
 * Routes are removed from here as the real controllers take them over.
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);
const reasonBody = new ZodPipe(z.object({ reason: reasonSchema }));
const looseBody = new ZodPipe(z.record(z.unknown()));
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const anyObject = { type: 'object', additionalProperties: true };

const settingsBody = obj(
  {
    countryId: { ...uuid, nullable: true },
    goldNisabGrams: str,
    silverNisabGrams: str,
    thresholdMetal: { type: 'string', enum: ['gold', 'silver'] },
    priceSource: { type: 'string', enum: ['global', 'local'] },
    banuHashimMayReceive: { type: 'boolean' },
    reassessMonths: { type: 'integer', enum: [6, 12, 24], nullable: true, description: 'null = ad hoc; the key is required' },
    childRule: { type: 'string', enum: ['follow_guardian', 'own_wealth_only'] },
    reason: str,
    reference: str,
  },
  ['countryId', 'goldNisabGrams', 'silverNisabGrams', 'thresholdMetal', 'priceSource', 'banuHashimMayReceive', 'reassessMonths', 'childRule', 'reason', 'reference'],
);
const reasonOnly = obj({ reason: str }, ['reason']);
const meeting = obj({ date: { type: 'string', example: '2026-12-11' }, method: { type: 'string', enum: ['in_person', 'video'] } }, ['date', 'method']);
const decisionBody = {
  oneOf: [
    obj({ decision: { type: 'string', enum: ['approve', 'waiting_list'] }, programIds: { type: 'array', items: uuid, minItems: 1 }, meeting, comment: str }, ['decision', 'programIds', 'meeting']),
    obj({ decision: { type: 'string', enum: ['deny'] }, reason: { type: 'string', enum: ['criteria', 'duplicate', 'unverified', 'moved', 'other'] }, comment: { ...str, description: 'Required when reason is other' } }, ['decision', 'reason']),
  ],
};

@Controller('api')
export class FamiliesStubsController {
  // ---- intake (Task 7)
  @Post('intake/drafts')
  @Permission('intake', 'country')
  @ApiBody({ schema: obj({ payload: anyObject }) })
  createDraft(@Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Put('intake/drafts/:id')
  @Permission('intake', 'country')
  @ApiBody({ schema: obj({ payload: anyObject }, ['payload']) })
  saveDraft(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('intake/drafts/:id/submit')
  @Permission('intake', 'country')
  @Idempotent()
  @ApiBody({ schema: obj({ confirmDuplicates: { type: 'boolean' } }) })
  submitDraft(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  // ---- households and persons (Task 8)
  @Get('households')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'zakat', required: false })
  @ApiQuery({ name: 'programId', required: false })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  listHouseholds(@Query() _q: Record<string, string>): never {
    return todo();
  }

  @Get('households/:id')
  @Permission('records', 'country')
  getHousehold(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Patch('persons/:id')
  @Permission('records', 'country')
  @ApiBody({ schema: anyObject })
  patchPerson(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('households/:id/members')
  @Permission('records', 'country')
  @ApiBody({ schema: anyObject })
  addMember(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('households/:id/head')
  @Permission('records', 'country')
  @ApiBody({ schema: obj({ personId: uuid, reason: str }, ['personId', 'reason']) })
  changeHead(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('households/:id/notes')
  @Permission('records', 'country')
  @ApiBody({ schema: obj({ body: str }, ['body']) })
  addNote(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('persons/:id/id-number')
  @Permission('records', 'country')
  @Idempotent()
  revealIdNumber(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- zakat settings and assessments (Task 9)
  @Post('zakat/settings')
  @Permission('zakat_settings', 'global')
  @ApiQuery({ name: 'preview', required: false, description: 'true = counts only, nothing is written' })
  @ApiBody({ schema: settingsBody })
  postZakatSettings(@Body(new ZodPipe(ZakatSettingsInputSchema)) _body: ZakatSettingsInput): never {
    return todo();
  }

  @Get('zakat/settings')
  @Permission('zakat_settings', 'global')
  @ApiQuery({ name: 'countryId', required: false })
  getZakatSettings(): never {
    return todo();
  }

  @Post('persons/:id/assessments')
  @Permission('zakat_assessment', 'country')
  @ApiBody({ schema: obj({ answers: anyObject, kind: { type: 'string', enum: ['intake', 'change', 'correction'] }, detail: str }, ['answers', 'kind']) })
  postAssessment(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Get('persons/:id/assessments')
  @Permission('zakat_assessment', 'country') // also readable with zakat_review (Task 9 widens this)
  listAssessments(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- wakalah (Task 10)
  @Post('persons/:id/wakalah')
  @Permission('records', 'country')
  @ApiBody({ schema: anyObject })
  recordWakalah(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Post('wakalah/:id/revoke')
  @Permission('records', 'country')
  @ApiBody({ schema: reasonOnly })
  revokeWakalah(@Param('id', uuidParam) _id: string, @Body(reasonBody) _body: { reason: string }): never {
    return todo();
  }

  @Get('persons/:id/wakalah')
  @Permission('records', 'country')
  listWakalah(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- notifications (Task 11)
  @Get('notifications')
  @Authenticated()
  listNotifications(): never {
    return todo();
  }

  @Post('notifications/:id/read')
  @Authenticated()
  readNotification(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- document types and documents (Task 12)
  @Get('document-types')
  @Permission('document_types', 'global')
  listDocumentTypes(): never {
    return todo();
  }

  @Post('document-types')
  @Permission('document_types', 'global')
  @ApiBody({ schema: obj({ nameAr: str, nameEn: str, area: { type: 'string', enum: ['general', 'medical'] } }, ['nameAr', 'nameEn', 'area']) })
  createDocumentType(@Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Patch('document-types/:id')
  @Permission('document_types', 'global')
  @ApiBody({ schema: anyObject })
  patchDocumentType(@Param('id', uuidParam) _id: string, @Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  @Delete('document-types/:id')
  @Permission('document_types', 'global')
  deleteDocumentType(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Post('persons/:id/documents')
  @Permission('records', 'country')
  @ApiBody({ schema: obj({ documentTypeId: uuid, contentType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] }, size: { type: 'integer', maximum: 10485760 } }, ['documentTypeId', 'contentType', 'size']) })
  requestUpload(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(UploadDocumentSchema)) _body: UploadDocumentInput): never {
    return todo();
  }

  @Post('documents/:id/confirm')
  @Permission('records', 'country')
  confirmDocument(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Post('persons/:id/documents/missing')
  @Permission('records', 'country')
  @ApiBody({ schema: obj({ documentTypeId: uuid, reason: { type: 'string', enum: ['lost', 'elsewhere', 'being_issued', 'never_had', 'other'] } }, ['documentTypeId', 'reason']) })
  markMissing(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(MissingDocumentSchema)) _body: MissingDocumentInput): never {
    return todo();
  }

  @Get('documents/:id/url')
  @Permission('records', 'country')
  documentUrl(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- review queue (Task 13)
  @Get('review')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'view', required: false, enum: ['open', 'done'] })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'mine', required: false })
  @ApiQuery({ name: 'since', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  listReview(@Query() _q: Record<string, string>): never {
    return todo();
  }

  @Post('review/:id/decision')
  @Permission('approve_applications', 'country')
  @Idempotent()
  @ApiBody({ schema: decisionBody })
  decide(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(ReviewDecisionSchema)) _body: ReviewDecisionInput): never {
    return todo();
  }

  @Post('review/:id/safeguarding')
  @Permission('approve_applications', 'country')
  @ApiBody({ schema: obj({ visitedOn: str, outcome: { type: 'string', enum: ['no_concerns', 'concerns'] }, comment: str }, ['visitedOn', 'outcome']) })
  safeguarding(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(SafeguardingSchema)) _body: SafeguardingInput): never {
    return todo();
  }

  @Post('review/:id/zakat')
  @Permission('zakat_review', 'country')
  @ApiBody({ schema: obj({ outcome: { type: 'string', enum: ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim'] }, reason: str }, ['outcome', 'reason']) })
  zakatReview(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(ZakatReviewSchema)) _body: ZakatReviewInput): never {
    return todo();
  }

  @Post('review/:id/undo')
  @Permission('approve_applications', 'country')
  undo(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  // ---- import (Task 14)
  @Post('imports')
  @Permission('approve_applications', 'country') // plan names beneficiaries + approve_applications; the stricter one is declared
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: obj({ file: { type: 'string', format: 'binary' }, mapping: { type: 'string', description: 'JSON ImportMapping' } }, ['file']) })
  createImport(): never {
    return todo();
  }

  @Post('imports/:id/validate')
  @Permission('approve_applications', 'country')
  validateImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Post('imports/:id/commit')
  @Permission('approve_applications', 'country')
  @Idempotent()
  commitImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Get('imports/:id')
  @Permission('approve_applications', 'country')
  getImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }
}

import { applyDecorators, Body, Controller, Delete, Get, HttpException, Patch, Post, Put } from '@nestjs/common';
import { ApiBody, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  AddRecipientsSchema, CloseSchema, CollectionInputSchema, DuplicateDecisionSchema, FundingSchema, IssueTokensSchema, LocationPatchSchema,
  LocationSchema, MarkInputSchema, OverrideAddSchema, OverrideDuplicateSchema, PartnerDocumentSchema, PartnerPatchSchema, PartnerSchema,
  ProgramPartnersSchema, ReopenSchema, ScanRequestSchema, SignedSheetSchema, StationSchema, CreateDistributionSchema, UpdateDistributionSchema,
  reasonSchema, type PermissionName,
} from '@bms/shared';
import { z, type ZodTypeAny } from 'zod';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';

/**
 * TEMPORARY (Phase 3b Task 1, deleted in Task 10): every route of Tasks 2 to 10 with its real permission and body
 * schema, answering 501, so the OpenAPI document and the web types exist before the implementations. Each task removes
 * its routes here when it implements them.
 */

/** Minimal Zod to OpenAPI for the request bodies (objects, arrays, enums, literals, primitives). */
function toSchema(s: ZodTypeAny): SchemaObject {
  const def = s._def as { typeName: string; [k: string]: unknown };
  switch (def.typeName) {
    case 'ZodEffects': return toSchema(def.schema as ZodTypeAny);
    case 'ZodOptional': case 'ZodDefault': return toSchema(def.innerType as ZodTypeAny);
    case 'ZodNullable': return { ...toSchema(def.innerType as ZodTypeAny), nullable: true };
    case 'ZodString': return { type: 'string' };
    case 'ZodNumber': return { type: 'number' };
    case 'ZodBoolean': return { type: 'boolean' };
    case 'ZodLiteral': return { enum: [def.value as string | boolean | number] };
    case 'ZodEnum': return { type: 'string', enum: def.values as string[] };
    case 'ZodArray': return { type: 'array', items: toSchema(def.type as ZodTypeAny) };
    case 'ZodObject': {
      const shape = (s as z.AnyZodObject).shape as Record<string, ZodTypeAny>;
      const properties: Record<string, SchemaObject> = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = toSchema(v);
        if (!v.isOptional()) required.push(k);
      }
      return { type: 'object', properties, required };
    }
    default: return {};
  }
}

const notImplemented = () => {
  throw new HttpException({ error: 'not_implemented', message: 'this route is not implemented yet' }, 501);
};

const refusal501 = { status: 501, description: 'not_implemented (temporary stub)' };
const stub = (body?: ZodTypeAny, idempotent = false) =>
  applyDecorators(
    ApiResponse(refusal501),
    ...(body ? [ApiBody({ schema: toSchema(body) })] : []),
    ...(idempotent ? [Idempotent()] : []),
  );

const none = z.object({});
const tokenRevoke = z.object({ reason: reasonSchema });
const ack: PermissionName = 'approve_overrides';

@Controller('api')
export class DistributionsStubsController {
  // ---- Task 2: locations, partners, program funders
  @Get('locations') @AnyPermission(['locations', 'distributions'], 'country') @stub()
  listLocations() { return notImplemented(); }
  @Post('locations') @Permission('locations', 'country') @stub(LocationSchema)
  createLocation(@Body() _b: unknown) { return notImplemented(); }
  @Patch('locations/:id') @Permission('locations', 'country') @stub(LocationPatchSchema)
  patchLocation(@Body() _b: unknown) { return notImplemented(); }

  @Get('partners') @AnyPermission(['partners', 'distributions'], 'country') @stub()
  listPartners() { return notImplemented(); }
  @Post('partners') @Permission('partners', 'country') @stub(PartnerSchema)
  createPartner(@Body() _b: unknown) { return notImplemented(); }
  @Get('partners/:id') @AnyPermission(['partners', 'distributions'], 'country') @stub()
  getPartner() { return notImplemented(); }
  @Patch('partners/:id') @Permission('partners', 'country') @stub(PartnerPatchSchema)
  patchPartner(@Body() _b: unknown) { return notImplemented(); }
  @Post('partners/:id/documents') @Permission('partners', 'country') @stub(PartnerDocumentSchema)
  addPartnerDocument(@Body() _b: unknown) { return notImplemented(); }
  @Get('partners/:id/snapshot') @AnyPermission(['partners', 'distributions'], 'country') @stub()
  partnerSnapshot() { return notImplemented(); }
  @Put('programs/:id/partners') @Permission('programs', 'country') @stub(ProgramPartnersSchema)
  setProgramPartners(@Body() _b: unknown) { return notImplemented(); }

  // ---- Task 4: distributions, recipients, funding
  @Get('distributions') @Permission('distributions', 'country') @stub()
  listDistributions() { return notImplemented(); }
  @Post('distributions') @Permission('distributions', 'country') @stub(CreateDistributionSchema, true)
  createDistribution(@Body() _b: unknown) { return notImplemented(); }
  @Get('distributions/:id') @Permission('distributions', 'country') @stub()
  getDistribution() { return notImplemented(); }
  @Patch('distributions/:id') @Permission('distributions', 'country') @stub(UpdateDistributionSchema)
  patchDistribution(@Body() _b: unknown) { return notImplemented(); }
  @Put('distributions/:id/funding') @Permission('distributions', 'country') @stub(FundingSchema)
  setFunding(@Body() _b: unknown) { return notImplemented(); }
  @Post('distributions/:id/stations') @Permission('distributions', 'country') @stub(StationSchema, true)
  addStation(@Body() _b: unknown) { return notImplemented(); }
  @Get('distributions/:id/recipients') @Permission('distributions', 'country') @stub()
  listRecipients() { return notImplemented(); }
  @Post('distributions/:id/recipients') @Permission('distributions', 'country') @stub(AddRecipientsSchema, true)
  addRecipients(@Body() _b: unknown) { return notImplemented(); }
  @Delete('distributions/:id/recipients/:rid') @Permission('distributions', 'country') @stub()
  removeRecipient() { return notImplemented(); }

  // ---- Task 5: digital ids
  @Post('households/:id/family-token') @AnyPermission(['distributions', 'beneficiaries'], 'country') @stub(none, true)
  issueFamilyToken() { return notImplemented(); }
  @Post('households/:id/family-token/revoke') @AnyPermission(['distributions', 'beneficiaries'], 'country') @stub(tokenRevoke)
  revokeFamilyToken(@Body() _b: unknown) { return notImplemented(); }
  @Post('distributions/:id/tokens') @Permission('distributions', 'country') @stub(IssueTokensSchema, true)
  issueDistributionTokens(@Body() _b: unknown) { return notImplemented(); }

  // ---- Task 6: collections
  @Post('distributions/:id/collections') @Permission('distributions', 'country') @stub(CollectionInputSchema)
  recordCollection(@Body() _b: unknown) { return notImplemented(); }
  @Post('distributions/:id/marks') @Permission('distributions', 'country') @stub(MarkInputSchema)
  markRecipient(@Body() _b: unknown) { return notImplemented(); }
  @Delete('distributions/:id/marks/:recipientId') @Permission('distributions', 'country') @stub()
  undoMark() { return notImplemented(); }
  @Post('distributions/:id/overrides/add') @Permission('distributions', 'country') @stub(OverrideAddSchema)
  overrideAdd(@Body() _b: unknown) { return notImplemented(); }
  @Post('distributions/:id/overrides/duplicate') @Permission(ack, 'country') @stub(OverrideDuplicateSchema)
  overrideDuplicate(@Body() _b: unknown) { return notImplemented(); }

  // ---- Task 7: scan
  @Post('distributions/:id/scan') @Permission('distributions', 'country') @stub(ScanRequestSchema)
  scan(@Body() _b: unknown) { return notImplemented(); }

  // ---- Task 8: print sheet and signed sheets
  @Get('distributions/:id/sheet') @Permission('distributions', 'country') @stub()
  printSheet() { return notImplemented(); }
  @Get('distributions/:id/signed-sheets') @Permission('distributions', 'country') @stub()
  listSignedSheets() { return notImplemented(); }
  @Post('distributions/:id/signed-sheets') @Permission('distributions', 'country') @stub(SignedSheetSchema)
  attachSignedSheet(@Body() _b: unknown) { return notImplemented(); }
  @Delete('distributions/:id/signed-sheets/:sid') @Permission('distributions', 'country') @stub()
  removeSignedSheet() { return notImplemented(); }

  // ---- Task 9: close, reopen, funding summary
  @Post('distributions/:id/close') @Permission('distributions', 'country') @stub(CloseSchema)
  close(@Body() _b: unknown) { return notImplemented(); }
  @Post('distributions/:id/reopen') @Permission(ack, 'country') @stub(ReopenSchema)
  reopen(@Body() _b: unknown) { return notImplemented(); }
  @Get('distributions/:id/funding-summary') @Permission('distributions', 'country') @stub()
  fundingSummary() { return notImplemented(); }

  // ---- Task 10: collected-twice review
  @Get('distribution-review') @Permission(ack, 'country') @stub()
  reviewItems() { return notImplemented(); }
  @Get('distribution-review/duplicates/:collectionId') @Permission(ack, 'country') @stub()
  reviewPair() { return notImplemented(); }
  @Post('distribution-review/duplicates/:collectionId/decision') @Permission(ack, 'country') @stub(DuplicateDecisionSchema)
  reviewDecide(@Body() _b: unknown) { return notImplemented(); }
  @Post('distribution-review/overrides/:recipientId/ack') @Permission(ack, 'country') @stub(none)
  reviewAckOverride() { return notImplemented(); }
}

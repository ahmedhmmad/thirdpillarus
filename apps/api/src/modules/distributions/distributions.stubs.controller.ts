import { applyDecorators, Body, Controller, Delete, Get, HttpException, Post } from '@nestjs/common';
import { ApiBody, ApiResponse } from '@nestjs/swagger';
import {
  CloseSchema, CollectionInputSchema, DuplicateDecisionSchema, IssueTokensSchema,
  MarkInputSchema, OverrideAddSchema, OverrideDuplicateSchema, ReopenSchema, ScanRequestSchema, SignedSheetSchema,
  reasonSchema, type PermissionName,
} from '@bms/shared';
import { z, type ZodTypeAny } from 'zod';
import { toSchema } from './distributions.openapi';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';

/**
 * TEMPORARY (Phase 3b Task 1, deleted in Task 10): every route of Tasks 2 to 10 with its real permission and body
 * schema, answering 501, so the OpenAPI document and the web types exist before the implementations. Each task removes
 * its routes here when it implements them.
 */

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

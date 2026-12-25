import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiResponse } from '@nestjs/swagger';
import { CURRENCY_CODES, RecordWakalahSchema, RevokeWakalahSchema, uuidSchema, type RecordWakalahInput, type RevokeWakalahInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { WakalahService } from './wakalah.service';

const uuidParam = new ZodPipe(uuidSchema);
const str = { type: 'string' };
const recordBody = {
  type: 'object' as const,
  required: ['scopes', 'consentMethod', 'wordingVersion'],
  properties: {
    scopes: { type: 'array', minItems: 1, items: { type: 'string', enum: ['orphan', 'rent', 'school', 'other'] } },
    otherProject: { ...str, description: 'Required when scopes include other' },
    consentMethod: { type: 'string', enum: ['signature', 'thumbprint', 'verbal_witness'] },
    witnessName: { ...str, description: 'Required with verbal_witness, together with witnessName2' },
    witnessName2: str,
    wordingVersion: str,
    validFrom: { ...str, example: '2026-12-11', description: 'Default today' },
    validUntil: { ...str, example: '2027-12-11', description: 'Omitted = until revoked' },
    onBehalfOf: { type: 'array', items: { type: 'string', format: 'uuid' }, description: 'Minors of the signer\'s household to cover as their guardian' },
  },
};

/** Revoke refusals: a stable code, an English message saying why and who can proceed, and the fields for the translated text. */
const refusal = (extra: Record<string, object> = {}) => ({
  schema: { type: 'object' as const, required: ['error', 'message'], properties: { error: str, message: str, ...extra } },
});

/** The country comes from x-country-id (checked by the permission guard); a record of another country answers 404. */
@Controller('api')
export class WakalahController {
  constructor(@Inject(WakalahService) private readonly wakalah: WakalahService) {}

  @Post('persons/:id/wakalah')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: recordBody })
  @ApiResponse({ status: 201, description: 'The recorded rows: the person first, then each covered minor' })
  @ApiResponse({
    status: 409,
    description: 'wakalah_wording_changed (params.current, params.sent): wordingVersion is not the version in use. GET /api/wakalah/wording returns it.',
    ...refusal({ params: { type: 'object', required: ['current', 'sent'], properties: { current: str, sent: str } } }),
  })
  record(
    @Param('id', uuidParam) id: string,
    @Body(new ZodPipe(RecordWakalahSchema)) body: RecordWakalahInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.wakalah.recordFor(req.ctx, countryId.toLowerCase(), id, body);
  }

  @Post('wakalah/:id/revoke')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: { type: 'object', required: ['reason'], properties: { reason: str } } })
  @ApiResponse({ status: 404, description: 'wakalah_not_found', ...refusal() })
  @ApiResponse({
    status: 409,
    description: 'wakalah_revoked (with revokedAt); held_balance: the last active wakalah of a person with zakat held for them (plan call 11). '
      + 'Finance revokes it with POST /api/ledger/revoke-payout. '
      + 'held_handovers_waiting (params.count): offline handovers paid from held zakat wait in Needs review; a Country Manager and Finance decide them first.',
    ...refusal({
      revokedAt: { type: 'string', format: 'date-time' },
      balances: {
        type: 'array',
        items: { type: 'object', required: ['currency', 'amount'], properties: { currency: { type: 'string', enum: [...CURRENCY_CODES] }, amount: { ...str, example: '324.00' } } },
      },
      requiredPermission: { type: 'string', enum: ['ledger_payout_revoke'] },
    }),
  })
  revoke(
    @Param('id', uuidParam) id: string,
    @Body(new ZodPipe(RevokeWakalahSchema)) body: RevokeWakalahInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.wakalah.revoke(req.ctx, countryId.toLowerCase(), id, body.reason);
  }

  @Get('persons/:id/wakalah')
  @Permission('records', 'country')
  list(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.wakalah.list(req.ctx, countryId.toLowerCase(), id);
  }

  @Get('persons/:id/wakalah/:wakalahId/evidence')
  @Permission('records', 'country')
  @Header('Cache-Control', 'no-store')
  @ApiResponse({
    status: 200,
    description: 'The signature or thumbprint taken on a phone for this wakalah, with a five-minute link; waiting = still on that phone. Empty when only the method was recorded. '
      + 'Each call that returns a link writes a document_view audit entry.',
    schema: {
      type: 'object', required: ['files'],
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object', required: ['kind', 'status', 'url'],
            properties: { kind: { type: 'string', enum: ['consent_signature', 'consent_thumbprint'] }, status: { type: 'string', enum: ['waiting', 'received'] }, url: { ...str, nullable: true } },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'wakalah_not_found: this person has no such wakalah in the selected country', ...refusal() })
  evidence(
    @Param('id', uuidParam) id: string,
    @Param('wakalahId', uuidParam) wakalahId: string,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.wakalah.evidence(req.ctx, countryId.toLowerCase(), id, wakalahId);
  }
}

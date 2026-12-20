import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { AID_KINDS, HOLDER_ROLES, SCAN_RESULTS, ScanDenialSchema, ScanRequestSchema, uuidSchema, type ScanDenialInput, type ScanRequestInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from './distributions.openapi';
import { ScanService, type ScanResponse } from './scan.service';

const str = { type: 'string' } as const;
const scanResponseSchema: SchemaObject = {
  type: 'object',
  required: ['result'],
  properties: {
    result: { type: 'string', enum: [...SCAN_RESULTS] },
    recipient: {
      type: 'object',
      required: ['id', 'householdRef', 'displayName', 'size', 'stationName', 'status', 'fund', 'mayReceive', 'items'],
      properties: {
        id: str, householdRef: { ...str, nullable: true }, displayName: str, size: { type: 'number' }, stationName: { ...str, nullable: true }, status: { ...str, nullable: true },
        fund: { type: 'string', enum: ['zakat', 'sadaqah'], nullable: true },
        mayReceive: { type: 'array', items: { type: 'object', required: ['name', 'note'], properties: { name: str, note: str } } },
        items: { type: 'array', items: { type: 'object', required: ['kind', 'amount'], properties: { kind: { type: 'string', enum: [...AID_KINDS] }, amount: str, item: str, quantity: { type: 'number' } } } },
        photoDocumentId: str,
        holder: { type: 'object', required: ['personId', 'name', 'role'], properties: { personId: str, name: str, role: { type: 'string', enum: [...HOLDER_ROLES] } } },
        collector: { type: 'object', required: ['id', 'name'], properties: { id: str, name: str } },
      },
    },
    previous: { type: 'object', required: ['at', 'stationName', 'staffName'], properties: { at: str, stationName: str, staffName: str, collectedByName: str } },
  },
};

/** Current clients send a hash. Legacy request bodies must also stay out of logs. */
@Controller('api')
export class ScanController {
  constructor(@Inject(ScanService) private readonly scan: ScanService) {}

  @Post('distributions/:id/scan')
  @Permission('distributions', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(ScanRequestSchema) })
  @ApiOkResponse({ schema: scanResponseSchema })
  resolve(
    @Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(ScanRequestSchema)) body: ScanRequestInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<ScanResponse> {
    return this.scan.resolve(req.ctx, id, body, c.toLowerCase());
  }

  /** Denying someone who is not on the list has no recipient row to mark, so the denial and its reason go to the scan log. */
  @Post('distributions/:id/scan-denials')
  @Permission('distributions', 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(ScanDenialSchema) })
  @ApiCreatedResponse({ schema: { type: 'object', required: ['id'], properties: { id: str } } })
  deny(
    @Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(ScanDenialSchema)) body: ScanDenialInput,
    @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx },
  ): Promise<{ id: string }> {
    return this.scan.deny(req.ctx, id, body, c.toLowerCase());
  }
}

import { Body, Controller, ForbiddenException, Get, Headers, Inject, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  ASSISTANCE_METHODS, ASSISTANCE_TYPES, CURRENCY_CODES, FUNDING_SOURCES, FUNDS, AssistanceCheckQuerySchema, LogAssistanceSchema,
  type AssistanceCheckQuery, type LogAssistanceInput,
} from '@bms/shared';
import { AnyPermission, Idempotent } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { AssistanceService } from './assistance.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', example: '2026-12-01' };
const currency = { type: 'string', enum: [...CURRENCY_CODES] };
const money = obj({ amount: { type: 'string', example: '500.500' }, currency }, ['amount', 'currency']);

const logBody = obj(
  {
    personId: { ...uuid, description: 'The person the aid is for' },
    collectedByPersonId: { ...uuid, description: 'The household member who received it' },
    programId: uuid,
    type: { type: 'string', enum: [...ASSISTANCE_TYPES] },
    typeOther: { ...str, description: 'Required when type is other' },
    method: { type: 'string', enum: [...ASSISTANCE_METHODS] },
    item: { ...str, description: 'Required when method is in_kind' },
    quantity: { type: 'integer', minimum: 1, description: 'Required when method is in_kind' },
    money,
    fund: { type: 'string', enum: [...FUNDS] },
    fundingSource: { type: 'string', enum: [...FUNDING_SOURCES], description: 'held_trust requires fund zakat' },
    eventDate: date,
    reference: str,
    notes: str,
    proofDocumentId: uuid,
    duplicateReason: { ...str, description: 'Required to save over a duplicate warning' },
  },
  ['personId', 'collectedByPersonId', 'programId', 'type', 'method', 'money', 'fund', 'fundingSource', 'eventDate'],
);

/**
 * Logging assistance. The country comes from x-country-id; a person of another country is 404. Pool events need
 * `assistance_log`, held-trust spends `ledger_record_spend` (403 forbidden_fund otherwise).
 */
@Controller('api')
export class AssistanceController {
  constructor(
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Post('assistance-events')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @Idempotent()
  @ApiBody({ schema: logBody })
  async log(@Body(new ZodPipe(LogAssistanceSchema)) body: LogAssistanceInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    const country = countryId.toLowerCase();
    const needs = body.fundingSource === 'held_trust' ? 'ledger_record_spend' : 'assistance_log';
    if (!(await this.perms.can(req.ctx.userId, country, needs))) {
      throw new ForbiddenException({ error: 'forbidden_fund', message: `this funding source needs ${needs}` });
    }
    return this.assistance.log(req.ctx, country, body);
  }

  @Get('assistance-events/check')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @ApiQuery({ name: 'personId', required: true, schema: uuid })
  @ApiQuery({ name: 'programId', required: true, schema: uuid })
  @ApiQuery({ name: 'type', required: true, enum: [...ASSISTANCE_TYPES] })
  @ApiQuery({ name: 'method', required: false, enum: [...ASSISTANCE_METHODS], description: 'Absent: any method of the type counts for the wakalah scope' })
  @ApiQuery({ name: 'fund', required: false, enum: [...FUNDS] })
  @ApiQuery({ name: 'fundingSource', required: false, enum: [...FUNDING_SOURCES] })
  @ApiQuery({ name: 'eventDate', required: false, schema: date, description: 'Default: today in the country' })
  @ApiQuery({ name: 'currency', required: false, enum: [...CURRENCY_CODES] })
  check(@Query(new ZodPipe(AssistanceCheckQuerySchema)) q: AssistanceCheckQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.assistance.check(req.ctx, countryId.toLowerCase(), q);
  }
}

/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Body, Controller, Get, NotImplementedException, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiQuery } from '@nestjs/swagger';
import {
  ReviewDecisionSchema,
  SafeguardingSchema,
  ZakatReviewSchema,
  reasonSchema,
  uuidSchema,
  type ReviewDecisionInput,
  type SafeguardingInput,
  type ZakatReviewInput,
} from '@bms/shared';
import { z } from 'zod';
import { Authenticated, Idempotent, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, shrinks as tasks 9 to 15 land; the document routes moved to DocumentsController in Task 12; the intake routes moved to IntakeController in Task 7): publishes every Phase 2 route in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands.
 * Routes are removed from here as the real controllers take them over.
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);
const reasonBody = new ZodPipe(z.object({ reason: reasonSchema }));
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };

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

import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { AssessmentInputSchema, uuidSchema, type AssessmentInput } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { AssessmentsService } from './assessments.service';

const uuidParam = new ZodPipe(uuidSchema);
const wealth = {
  type: 'object',
  nullable: true,
  description: 'Amounts are decimal text in the stated currency',
  required: ['currency', 'monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'],
  properties: Object.fromEntries(['currency', 'monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'].map((k) => [k, { type: 'string' }])),
};
const tri = { type: 'string', enum: ['yes', 'no', 'unsure'] };

@Controller('api')
export class AssessmentsController {
  constructor(@Inject(AssessmentsService) private readonly assessments: AssessmentsService) {}

  @Post('persons/:id/assessments')
  @Permission('zakat_assessment', 'country')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['answers', 'kind'],
      properties: {
        answers: { type: 'object', required: ['muslim', 'sayyid'], properties: { muslim: tri, sayyid: tri, wealth } },
        kind: { type: 'string', enum: ['intake', 'change', 'correction'] },
        detail: { type: 'string' },
      },
    },
  })
  record(
    @Param('id', uuidParam) id: string,
    @Body(new ZodPipe(AssessmentInputSchema)) body: AssessmentInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.assessments.record(req.ctx, countryId.toLowerCase(), id, { muslim: body.answers.muslim, sayyid: body.answers.sayyid, wealth: body.answers.wealth ?? null }, body.kind, body.detail);
  }

  @Get('persons/:id/assessments')
  @AnyPermission(['zakat_assessment', 'zakat_review'], 'country')
  history(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.assessments.history(req.ctx, countryId.toLowerCase(), id);
  }
}

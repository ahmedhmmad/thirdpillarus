import { Body, Controller, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { IssueTokensSchema, reasonSchema, uuidSchema, type IssueTokensInput } from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from './distributions.openapi';
import { TokensService, type IssuedFamily, type IssuedItem } from './tokens.service';

const uuidParam = new ZodPipe(uuidSchema);
const RevokeSchema = z.object({ reason: reasonSchema, holderPersonId: uuidSchema.optional() });
const IssueFamilySchema = z.object({ holderPersonId: uuidSchema.optional() }).default({});

/** A replay of the issue request is answered without the plaintext: it is shown once. */
const redactTokens = (body: unknown): unknown =>
  body && typeof body === 'object' ? { ...(body as object), items: [], tokensShownOnce: true } : body;

/** The country is the x-country-id header, checked by the permission guard. */
@Controller('api')
export class TokensController {
  constructor(@Inject(TokensService) private readonly tokens: TokensService) {}

  @Post('households/:id/family-token')
  @AnyPermission(['records_edit', 'distributions'], 'country')
  @HttpCode(201)
  @ApiBody({ schema: toSchema(IssueFamilySchema) })
  issueFamily(@Param('id', uuidParam) id: string, @Body(new ZodPipe(IssueFamilySchema)) body: { holderPersonId?: string | undefined }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<IssuedFamily & { cards: IssuedFamily[] }> {
    return this.tokens.issueForHousehold(req.ctx, c.toLowerCase(), id, body.holderPersonId);
  }

  @Post('households/:id/family-token/revoke')
  @AnyPermission(['records_edit', 'distributions'], 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(RevokeSchema) })
  async revokeFamily(@Param('id', uuidParam) id: string, @Body(new ZodPipe(RevokeSchema)) body: { reason: string; holderPersonId?: string | undefined }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ ok: true }> {
    await this.tokens.revokeForHousehold(req.ctx, c.toLowerCase(), id, body.holderPersonId, body.reason);
    return { ok: true };
  }

  @Post('distributions/:id/tokens')
  @Permission('distributions', 'country')
  @Idempotent({ redactResponse: redactTokens })
  @HttpCode(201)
  @ApiBody({ schema: toSchema(IssueTokensSchema) })
  issueForDistribution(@Param('id', uuidParam) id: string, @Body(new ZodPipe(IssueTokensSchema)) body: IssueTokensInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ items: IssuedItem[]; warnOfflinePhones: boolean }> {
    return this.tokens.issueForDistribution(req.ctx, c.toLowerCase(), id, body.recipientIds);
  }
}

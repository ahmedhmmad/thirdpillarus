import { Body, Controller, Get, Inject, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ConfirmDaySchema, EnterRateSchema, RateForQuerySchema, type ConfirmDayInput, type EnterRateInput } from './rates.schemas';
import { RatesService, type RateRow } from './rates.service';

class MetalQuoteDoc {
  @ApiProperty({ type: String, description: 'Decimal text; Arabic-Indic digits accepted' }) price!: string;
  @ApiProperty({ type: String, example: 'EGP' }) priceCurrency!: string;
  @ApiProperty({ type: String, enum: ['gram', 'troy_ounce'] }) unit!: string;
  @ApiProperty({ type: Number, enum: [24, 21, 18] }) karat!: number;
  @ApiPropertyOptional({ type: String, description: 'USD per unit of priceCurrency; defaults to the latest confirmed rate' }) fxUsdPerUnit?: string;
}
class EnterRateDoc {
  @ApiProperty({ type: String, example: '2026-12-10' }) rateDate!: string;
  @ApiProperty({ type: String, example: 'XAU' }) currency!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) countryId?: string | null;
  @ApiPropertyOptional({ type: String, description: 'USD per unit (decimal text)' }) usdPerUnit?: string;
  @ApiPropertyOptional({ type: MetalQuoteDoc }) metal?: MetalQuoteDoc;
  @ApiProperty({ type: String, enum: ['manual', 'feed'], default: 'manual' }) source!: string;
  @ApiPropertyOptional({ type: String }) reason?: string;
}
class ConfirmDayDoc {
  @ApiProperty({ type: String, example: '2026-12-10' }) date!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) countryId?: string | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' }, description: 'Acknowledgements: "ratio" or a currency code' })
  reasons?: Record<string, string>;
}

@Controller('api/rates')
export class RatesController {
  constructor(@Inject(RatesService) private readonly rates: RatesService) {}

  @Post()
  @Permission('rates', 'country')
  @ApiBody({ type: EnterRateDoc })
  enter(@Body(new ZodPipe(EnterRateSchema)) body: EnterRateInput, @Req() req: { ctx: RequestCtx }): Promise<RateRow> {
    return this.rates.enter(req.ctx, body);
  }

  @Post('confirm-day')
  @Permission('rates', 'country')
  @ApiBody({ type: ConfirmDayDoc })
  async confirmDay(@Body(new ZodPipe(ConfirmDaySchema)) body: ConfirmDayInput, @Req() req: { ctx: RequestCtx }): Promise<{ ok: true; confirmed: number }> {
    const confirmed = await this.rates.confirmDay(req.ctx, body.date, body.countryId ?? null, body.reasons);
    return { ok: true, confirmed };
  }

  @Get('for')
  @Permission('rates', 'country')
  @ApiQuery({ name: 'currency', example: 'XAU' })
  @ApiQuery({ name: 'date', example: '2026-12-10' })
  @ApiQuery({ name: 'countryId', required: false })
  rateFor(@Query(new ZodPipe(RateForQuerySchema)) q: { currency: string; date: string; countryId?: string }, @Req() req: { ctx: RequestCtx }) {
    return this.rates.rateFor(req.ctx, q.currency, q.date, q.countryId);
  }
}

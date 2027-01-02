import { Body, Controller, ForbiddenException, Get, Headers, Inject, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { ConfirmDaySchema, EnterRateSchema, RateForQuerySchema, type ConfirmDayInput, type EnterRateInput } from './rates.schemas';
import { PermissionsService } from '../identity/permissions.service';
import { RatesService, type FetchedRates, type NisabBasis, type RateRow } from './rates.service';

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
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' }, description: 'Acknowledgements: "ratio", a currency code, or "distributions" with the refs of the open_distributions refusal' })
  reasons?: Record<string, string>;
}

class FetchedRateDoc {
  @ApiProperty({ type: String, example: 'ILS' }) currency!: string;
  @ApiProperty({ type: String, description: 'USD per unit; for XAU and XAG USD per gram (24k)' }) usdPerUnit!: string;
  @ApiProperty({ type: String, enum: ['proposed', 'confirmed'] }) status!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The confirmed rate in use for that day now' }) inUse!: string | null;
}
class NisabDoc {
  @ApiProperty({ type: String, enum: ['XAU', 'XAG'], description: 'The threshold metal in force' }) metal!: string;
  @ApiProperty({ type: String, example: '87.48' }) grams!: string;
  @ApiProperty({ type: String, enum: ['global', 'local'] }) priceSource!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The confirmed price in use today; null when there is none' }) usdPerGram!: string | null;
}
class CountryNisabDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: NisabDoc, nullable: true, description: 'null: no zakat settings are in force there' }) nisab!: NisabDoc | null;
}
class NisabAnswerDoc {
  @ApiProperty({ type: [CountryNisabDoc], description: 'Every country the caller holds `rates` in' }) countries!: CountryNisabDoc[];
}
class FetchedRatesDoc {
  @ApiProperty({ type: String, example: '2026-12-10' }) date!: string;
  @ApiProperty({ type: [FetchedRateDoc] }) rates!: FetchedRateDoc[];
  @ApiProperty({ type: [String], description: 'Prices the service did not send' }) missing!: string[];
}

const MISMATCH = { status: 403, description: 'permission_denied, or country_mismatch: countryId is not the x-country-id country' } as const;

/** The guard checked `rates` in the x-country-id country, so a rate of a country must name that same one. */
function sameCountry(countryId: string | null | undefined, header: string): void {
  if (!countryId || countryId.toLowerCase() === header.toLowerCase()) return;
  throw new ForbiddenException({
    error: 'country_mismatch',
    message: 'The countryId and the x-country-id header differ, so nothing was done. Send the same country id in both. A rate of a country needs the rates permission in that country: ask a System Admin for it.',
    params: {},
  });
}

/**
 * Every route (but reading one rate, see `for`) needs `rates` in the country the rate is about. A rate for all countries (no countryId) belongs to none: it needs `rates` in
 * the x-country-id country, so Finance of any open country enters and confirms it (spec §5, Rates: Finance).
 */
@Controller('api/rates')
export class RatesController {
  constructor(@Inject(RatesService) private readonly rates: RatesService, @Inject(PermissionsService) private readonly perms: PermissionsService) {}

  @Post()
  @Permission('rates', 'country')
  @ApiBody({ type: EnterRateDoc })
  @ApiResponse(MISMATCH)
  enter(@Body(new ZodPipe(EnterRateSchema)) body: EnterRateInput, @Headers('x-country-id') country: string, @Req() req: { ctx: RequestCtx }): Promise<RateRow> {
    sameCountry(body.countryId, country);
    return this.rates.enter(req.ctx, body);
  }

  /** Gets today's prices for all countries and saves them as proposed. Errors: feed_off, feed_key, feed_limit, feed_unavailable (422). */
  @Post('fetch')
  @Permission('rates', 'country')
  @ApiCreatedResponse({ type: FetchedRatesDoc })
  fetchNow(@Req() req: { ctx: RequestCtx }): Promise<FetchedRates> {
    return this.rates.fetchNow(req.ctx);
  }

  @Post('confirm-day')
  @Permission('rates', 'country')
  @ApiBody({ type: ConfirmDayDoc })
  @ApiResponse(MISMATCH)
  async confirmDay(@Body(new ZodPipe(ConfirmDaySchema)) body: ConfirmDayInput, @Headers('x-country-id') country: string, @Req() req: { ctx: RequestCtx }): Promise<{ ok: true; confirmed: number }> {
    sameCountry(body.countryId, country);
    const confirmed = await this.rates.confirmDay(req.ctx, body.date, body.countryId ?? null, body.reasons);
    return { ok: true, confirmed };
  }

  /** What the nisab is worked out from now, in each country the caller holds `rates` in. Finance enters the prices but cannot open the zakat settings, so the page reads only this. */
  @Get('nisab')
  @Permission('rates', 'country')
  @ApiOkResponse({ type: NisabAnswerDoc })
  async nisab(@Req() req: { ctx: RequestCtx }): Promise<{ countries: Array<{ countryId: string; nisab: NisabBasis | null }> }> {
    const open = (await this.perms.countriesWith(req.ctx.userId, 'rates')).filter((c) => req.ctx.countryIds.includes(c));
    return { countries: await this.rates.nisabBasis(req.ctx, open) };
  }

  /** Also read by whoever holds `country_settings` (System Admin only): the Countries page shows the rate. Everything that changes a rate needs `rates`. */
  @Get('for')
  @AnyPermission(['rates', 'country_settings'], 'country')
  @ApiQuery({ name: 'currency', example: 'XAU' })
  @ApiQuery({ name: 'date', example: '2026-12-10' })
  @ApiQuery({ name: 'countryId', required: false })
  @ApiResponse(MISMATCH)
  rateFor(@Query(new ZodPipe(RateForQuerySchema)) q: { currency: string; date: string; countryId?: string }, @Headers('x-country-id') country: string, @Req() req: { ctx: RequestCtx }) {
    sameCountry(q.countryId, country);
    return this.rates.rateFor(req.ctx, q.currency, q.date, q.countryId);
  }
}

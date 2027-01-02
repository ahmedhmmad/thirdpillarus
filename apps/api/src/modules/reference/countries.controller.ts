import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  CountryLockSchema, CountrySettingsPatchSchema, CreateCountrySchema, CURRENCY_CODES, uuidSchema,
  type CountryLockInput, type CountrySettingsPatch, type CreateCountryInput, type Page, type PageQuery,
} from '@bms/shared';
import { Authenticated, Permission } from '../../platform/permission';
import { pageQueryPipe } from '../../platform/pagination';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { CountriesService, type CountryRow } from './countries.service';

const uuidParam = new ZodPipe(uuidSchema);

class SettingsDoc {
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Merged into the existing settings' }) settings!: Record<string, unknown>;
  @ApiProperty({ type: String, required: false, enum: CURRENCY_CODES, description: 'Refused (409 country_currency_fixed) once the country has registrations or amounts' }) currency?: string;
  @ApiProperty({ type: String, required: false, description: 'Such as +20' }) phoneCode?: string;
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
}
class CreateCountryDoc {
  @ApiProperty({ type: String, description: 'Two letters, used in family IDs' }) code!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiProperty({ type: String }) nameAr!: string;
  @ApiProperty({ type: String, enum: CURRENCY_CODES }) currency!: string;
  @ApiProperty({ type: String, description: 'Such as +962' }) phoneCode!: string;
  @ApiProperty({ type: String, description: 'IANA name, such as Asia/Amman' }) timeZone!: string;
}
class LockDoc {
  @ApiProperty({ type: String }) reason!: string;
}

// Route params are named :countryId so PermissionGuard applies country scope to them.
@Controller('api/countries')
export class CountriesController {
  constructor(@Inject(CountriesService) private readonly countries: CountriesService) {}

  @Get()
  @Authenticated()
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<CountryRow>> {
    return this.countries.list(req.ctx, q);
  }

  @Post()
  @Permission('country_settings', 'global')
  @ApiBody({ type: CreateCountryDoc })
  @ApiResponse({ status: 409, description: 'country_code_exists (code)' })
  create(@Body(new ZodPipe(CreateCountrySchema)) body: CreateCountryInput, @Req() req: { ctx: RequestCtx }): Promise<CountryRow> {
    return this.countries.create(req.ctx, body);
  }

  @Patch(':countryId/settings')
  @Permission('country_settings', 'country')
  @ApiBody({ type: SettingsDoc })
  settings(
    @Param('countryId', uuidParam) id: string,
    @Body(new ZodPipe(CountrySettingsPatchSchema)) body: CountrySettingsPatch,
    @Req() req: { ctx: RequestCtx },
  ): Promise<CountryRow> {
    return this.countries.updateSettings(req.ctx, id, body);
  }

  @Post(':countryId/lock')
  @Permission('country_lock', 'country')
  @ApiBody({ type: LockDoc })
  lock(@Param('countryId', uuidParam) id: string, @Body(new ZodPipe(CountryLockSchema)) body: CountryLockInput, @Req() req: { ctx: RequestCtx }) {
    return this.countries.lock(req.ctx, id, body);
  }

  @Post(':countryId/unlock')
  @Permission('country_lock', 'country', { whileLocked: true })
  unlock(@Param('countryId', uuidParam) id: string, @Req() req: { ctx: RequestCtx }) {
    return this.countries.unlock(req.ctx, id);
  }
}

import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiQuery } from '@nestjs/swagger';
import {
  CountryLockSchema, CountrySettingsPatchSchema, uuidSchema,
  type CountryLockInput, type CountrySettingsPatch, type Page, type PageQuery,
} from '@bms/shared';
import { Authenticated, Permission } from '../../platform/permission';
import { pageQueryPipe } from '../../platform/pagination';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { CountriesService, type CountryRow } from './countries.service';

const uuidParam = new ZodPipe(uuidSchema);

class SettingsDoc {
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Merged into the existing settings' }) settings!: Record<string, unknown>;
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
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
  @Permission('country_settings', 'country')
  @ApiBody({ type: LockDoc })
  lock(@Param('countryId', uuidParam) id: string, @Body(new ZodPipe(CountryLockSchema)) body: CountryLockInput, @Req() req: { ctx: RequestCtx }) {
    return this.countries.lock(req.ctx, id, body);
  }

  /** 202 while waiting for the second system admin; 201 once the country is unlocked. */
  @Post(':countryId/unlock')
  @Permission('country_settings', 'country')
  async unlock(
    @Param('countryId', uuidParam) id: string,
    @Req() req: { ctx: RequestCtx },
    @Res({ passthrough: true }) res: { status(n: number): unknown },
  ) {
    const r = await this.countries.unlock(req.ctx, id);
    res.status(r.unlocked ? 201 : 202);
    return r;
  }
}

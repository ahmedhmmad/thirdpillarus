import { Controller, Get, Header, Inject, UseGuards } from '@nestjs/common';
import { FieldConfigSchema, type FieldConfig } from '@bms/shared';
import { Authenticated } from '../../platform/permission';
import { minAppVersion, FieldClientGuard } from './field-client.guard';
import { field } from './field.openapi';
import { FIELD_SETTINGS } from './field.settings';
import type { FieldSettings } from '../../config';

/** The phone's settings. The minimum version is read per request, as the guard does, so raising it needs no restart. */
@Controller('api')
@UseGuards(FieldClientGuard)
export class FieldConfigController {
  constructor(@Inject(FIELD_SETTINGS) private readonly settings: FieldSettings) {}

  @Get('field/config') @Authenticated() @Header('Cache-Control', 'no-store')
  @field({ implemented: true, ok: FieldConfigSchema, refusals: { 403: 'device_not_registered, device_revoked', 410: 'device_wipe', 426: 'app_update_required' } })
  get(): FieldConfig {
    return { onlineTimeoutMs: this.settings.onlineTimeoutMs, minAppVersion: minAppVersion(), packageMaxAgeHours: 24, changesIntervalSeconds: 60 };
  }
}

import { Module } from '@nestjs/common';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { WakalahController } from './wakalah.controller';
import { WakalahService } from './wakalah.service';
import { ZakatService } from './zakat.service';

@Module({
  controllers: [SettingsController, AssessmentsController, WakalahController],
  providers: [SettingsService, AssessmentsService, ZakatService, WakalahService],
  exports: [ZakatService, WakalahService],
})
export class ZakatModule {}

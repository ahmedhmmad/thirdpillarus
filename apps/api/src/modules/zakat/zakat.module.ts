import { Module } from '@nestjs/common';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { WakalahController } from './wakalah.controller';
import { WakalahService } from './wakalah.service';
import { WakalahWordingController } from './wakalah-wording.controller';
import { WakalahWordingService } from './wakalah-wording.service';
import { ZakatService } from './zakat.service';

@Module({
  controllers: [SettingsController, AssessmentsController, WakalahController, WakalahWordingController],
  providers: [SettingsService, AssessmentsService, ZakatService, WakalahService, WakalahWordingService],
  exports: [ZakatService, WakalahService],
})
export class ZakatModule {}

import { Module } from '@nestjs/common';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { ZakatService } from './zakat.service';

@Module({
  controllers: [SettingsController, AssessmentsController],
  providers: [SettingsService, AssessmentsService, ZakatService],
  exports: [ZakatService],
})
export class ZakatModule {}

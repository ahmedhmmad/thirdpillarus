import { Module } from '@nestjs/common';
import { CountriesController } from './countries.controller';
import { CountriesService } from './countries.service';
import { ProgramsController } from './programs.controller';
import { ProgramsService } from './programs.service';
import { FormSettingsController } from './form-settings.controller';
import { FormSettingsService } from './form-settings.service';

@Module({
  controllers: [CountriesController, ProgramsController, FormSettingsController],
  providers: [CountriesService, ProgramsService, FormSettingsService],
})
export class ReferenceModule {}

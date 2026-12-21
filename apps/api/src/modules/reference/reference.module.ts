import { Module } from '@nestjs/common';
import { CountriesController } from './countries.controller';
import { CountriesService } from './countries.service';
import { ProgramsController } from './programs.controller';
import { ProgramsService } from './programs.service';
import { FormSettingsController } from './form-settings.controller';
import { FormSettingsService } from './form-settings.service';
import { TagsController } from './tags.controller';
import { TagsService } from './tags.service';

@Module({
  controllers: [CountriesController, ProgramsController, FormSettingsController, TagsController],
  providers: [CountriesService, ProgramsService, FormSettingsService, TagsService],
})
export class ReferenceModule {}

import { Module } from '@nestjs/common';
import { CountriesController } from './countries.controller';
import { CountriesService } from './countries.service';
import { ProgramsController } from './programs.controller';
import { ProgramsService } from './programs.service';

@Module({
  controllers: [CountriesController, ProgramsController],
  providers: [CountriesService, ProgramsService],
})
export class ReferenceModule {}
